import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { Duplex } from 'node:stream'
import { RTCPeerConnection, SessionDescription, type RTCDataChannel, type RTCPeerConnectionConfig } from 'werift'
import type * as C from '../../../contracts/index.js'
import { NetworkError } from '../../../errors.js'
import { deriveDeviceId } from '../../../internal/identity.js'
import type { SignalingExchange, SignalingMessage } from '../../../utilities/signaling/types.js'

const SPKI_PREFIX = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
const MAX_MESSAGE = 64 * 1024
const CONTROL = 0
const DATA = 1

export interface WebRtcEndpointAddress { readonly signaling?: string; readonly peerRef?: C.DeviceId }
export interface WebRtcTransportProviderOptions {
  readonly name: string
  readonly type: C.TransportType
  readonly signaling: SignalingExchange
  readonly iceServers?: RTCPeerConnectionConfig['iceServers']
  readonly iceInterfaceAddresses?: RTCPeerConnectionConfig['iceInterfaceAddresses']
  readonly dialTimeoutMs?: number
  readonly maxBufferedBytes?: number
  readonly maxPendingNegotiations?: number
  readonly signalingName?: string
}

type Hello = { kind: 'hello'; nonce: string; id: string; publicKey: string; group: string; usage: C.ConnectionUsage; fingerprint: string; signature: string }
type Ack = { kind: 'ack'; nonce: string; remoteNonce: string; id: string; publicKey: string; fingerprint: string; signature: string }
type Confirm = { kind: 'confirm'; nonce: string; remoteNonce: string; signature: string }
type Control = Hello | Ack | Confirm | { kind: 'accepted' } | { kind: 'rejected'; code: C.NetworkErrorCode; message: string } | { kind: 'open'; protocol: string } | { kind: 'open-ok' } | { kind: 'open-reject'; code: C.NetworkErrorCode; message: string } | { kind: 'end' }
type PendingOpen = { resolve: (stream: C.ByteChannel) => void; reject: (error: Error) => void; signal?: AbortSignal; onAbort?: () => void; timer?: ReturnType<typeof setTimeout> }

export class WebRtcTransportProvider implements C.TransportProvider {
  readonly name: string
  readonly type: C.TransportType
  readonly capabilities: C.TransportCapabilities = { multiplex: false, dedicated: true }
  private readonly options: WebRtcTransportProviderOptions
  context: C.TransportContext | undefined
  private disposeSignaling: C.Dispose | undefined
  private readonly connections = new Set<WebRtcConnection>()
  private readonly pending = new Map<string, WebRtcConnection>()
  private readonly inboundPending = new Map<string, { connection: WebRtcConnection; timer: ReturnType<typeof setTimeout> }>()
  private endpointDispose: C.Dispose | undefined

  constructor(options: WebRtcTransportProviderOptions) {
    this.options = options
    this.name = options.name
    this.type = options.type
  }

  canDial(endpoint: C.DeviceEndpoint): boolean {
    if (endpoint.transport !== this.type || !isWebRtcEndpointAddress(endpoint.address)) return false
    const signaling = (endpoint.address as WebRtcEndpointAddress).signaling
    return signaling === undefined || signaling === (this.options.signalingName ?? 'manual')
  }

  start(context: C.TransportContext): void {
    if (this.context) return
    this.context = context
    this.options.signaling.configure?.(context.localIdentity, context.localKey)
    this.endpointDispose = context.publishEndpoints([{ transport: this.type, address: { signaling: this.options.signalingName ?? 'manual', peerRef: context.localIdentity.id } }])
    this.disposeSignaling = this.options.signaling.subscribe((message) => this.handleSignal(message))
  }

  async stop(): Promise<void> {
    await this.disposeSignaling?.()
    this.disposeSignaling = undefined
    this.endpointDispose?.()
    this.endpointDispose = undefined
    this.context = undefined
    for (const pending of this.inboundPending.values()) {
      clearTimeout(pending.timer)
      pending.connection.abort(new NetworkError('PROVIDER_UNAVAILABLE', 'WebRTC provider stopped'))
    }
    this.inboundPending.clear()
    const connections = [...this.connections]
    this.connections.clear()
    await Promise.all(connections.map((connection) => connection.close()))
    this.pending.clear()
  }

  async dial(endpoint: C.DeviceEndpoint, context: C.TransportDialContext): Promise<C.TransportConnection> {
    if (!this.context) throw new NetworkError('PROVIDER_UNAVAILABLE', 'WebRTC provider is not started')
    if (!this.canDial(endpoint)) throw new NetworkError('ENDPOINT_INVALID', 'WebRTC endpoint is invalid')
    const peerRef = (endpoint.address as WebRtcEndpointAddress).peerRef
    if (peerRef !== undefined && peerRef !== context.expectedPeer) throw new NetworkError('IDENTITY_MISMATCH', 'WebRTC endpoint peer does not match the expected device')
    if (context.binding.usage !== 'dedicated') throw new NetworkError('CONNECTION_POLICY_UNSUPPORTED', 'WebRTC provider supports dedicated connections only')
    const negotiationId = randomUUID()
    const pc = this.createPeerConnection()
    const channel = pc.createDataChannel('dsh-device-network', { ordered: true })
    const connection = new WebRtcConnection(this, pc, channel, context.binding, context.localIdentity, this.context.localKey, this.options.maxBufferedBytes)
    connection.remoteId = context.expectedPeer
    this.connections.add(connection)
    this.pending.set(negotiationId, connection)
    const timer = setTimeout(() => connection.abort(new NetworkError('CONNECT_TIMEOUT', 'WebRTC dial timed out')), Math.max(1, Math.min(context.timeoutMs ?? this.options.dialTimeoutMs ?? 15_000, this.options.dialTimeoutMs ?? 15_000)))
    const removeAbort = () => context.signal?.removeEventListener('abort', onAbort)
    const onAbort = () => connection.abort(new NetworkError('CANCELLED', 'WebRTC dial was cancelled'))
    context.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      const local = pc.localDescription
      if (!local) throw new NetworkError('CONNECTION_FAILED', 'WebRTC did not produce a local description')
      connection.setLocalFingerprint(fingerprintFromSdp(local.sdp))
      await this.options.signaling.send({ negotiationId, to: context.expectedPeer, type: 'offer', payload: { type: local.type, sdp: local.sdp }, expiresAt: Date.now() + (this.options.dialTimeoutMs ?? 15_000) }, context.signal)
      await connection.waitAuthenticated(context.signal)
      this.pending.delete(negotiationId)
      return connection
    } catch (error) {
      this.pending.delete(negotiationId)
      void this.options.signaling.send({ negotiationId, to: context.expectedPeer, type: 'cancel', payload: null, expiresAt: Date.now() + 5_000 }).catch(() => {})
      connection.abort(error instanceof Error ? error : new Error(String(error)))
      throw error instanceof NetworkError ? error : new NetworkError('CONNECTION_FAILED', 'WebRTC dial failed', { cause: error })
    } finally {
      clearTimeout(timer)
      removeAbort()
    }
  }

  remove(connection: WebRtcConnection): void {
    this.connections.delete(connection)
    this.completeInbound(connection)
  }
  /** Ends the short-lived offer/answer admission deadline once Core has accepted the connection. */
  completeInbound(connection: WebRtcConnection): void {
    for (const [negotiationId, pending] of this.inboundPending) {
      if (pending.connection !== connection) continue
      clearTimeout(pending.timer)
      this.inboundPending.delete(negotiationId)
    }
  }
  private createPeerConnection(): RTCPeerConnection { return new RTCPeerConnection({ iceServers: this.options.iceServers ?? [], iceUseDefaultStunServer: false, iceUseIpv6: false, ...(this.options.iceInterfaceAddresses === undefined ? {} : { iceInterfaceAddresses: this.options.iceInterfaceAddresses }) }) }

  private async handleSignal(message: SignalingMessage): Promise<void> {
    const context = this.context
    if (!context || message.to !== context.localIdentity.id) return
    if (message.expiresAt <= Date.now()) return
    if (message.type === 'cancel') {
      const pending = this.pending.get(message.negotiationId) ?? this.inboundPending.get(message.negotiationId)?.connection
      if (pending && pending.remoteId === message.from) pending.abort(new NetworkError('CANCELLED', 'WebRTC negotiation cancelled'))
      return
    }
    const payload = message.payload
    if (!payload || typeof payload !== 'object' || typeof (payload as { type?: unknown }).type !== 'string' || typeof (payload as { sdp?: unknown }).sdp !== 'string') return
    if (message.type === 'answer') {
      const connection = this.pending.get(message.negotiationId)
      if (!connection || connection.remoteId !== message.from) return
      try {
        connection.setExpectedRemoteFingerprint(fingerprintFromSdp((payload as { sdp: string }).sdp))
        await connection.pc.setRemoteDescription({ type: (payload as { type: 'answer' }).type, sdp: (payload as { sdp: string }).sdp })
      } catch (error) {
        connection.abort(error instanceof Error ? error : new Error(String(error)))
      }
      return
    }
    if (message.type !== 'offer') return
    if (this.inboundPending.has(message.negotiationId)) return
    if (this.inboundPending.size >= (this.options.maxPendingNegotiations ?? 16)) return
    const pc = this.createPeerConnection()
    const connection = new WebRtcConnection(this, pc, undefined, { group: 'default', usage: 'dedicated' }, context.localIdentity, context.localKey, this.options.maxBufferedBytes, false)
    connection.remoteId = message.from
    this.connections.add(connection)
    const negotiationTimeout = Math.max(1, Math.min(message.expiresAt - Date.now(), this.options.dialTimeoutMs ?? 15_000))
    const pendingTimer = setTimeout(() => {
      connection.abort(new NetworkError('CONNECT_TIMEOUT', 'WebRTC negotiation timed out'))
      this.inboundPending.delete(message.negotiationId)
    }, negotiationTimeout)
    this.inboundPending.set(message.negotiationId, { connection, timer: pendingTimer })
    void connection.closed.then(() => {
      const pending = this.inboundPending.get(message.negotiationId)
      if (pending?.connection === connection) {
        clearTimeout(pending.timer)
        this.inboundPending.delete(message.negotiationId)
      }
    })
    pc.onDataChannel.subscribe((channel) => connection.attachChannel(channel))
    try {
      connection.setExpectedRemoteFingerprint(fingerprintFromSdp((payload as { sdp: string }).sdp))
      await pc.setRemoteDescription({ type: (payload as { type: 'offer' }).type, sdp: (payload as { sdp: string }).sdp })
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      const local = pc.localDescription
      if (!local) throw new NetworkError('CONNECTION_FAILED', 'WebRTC did not produce an answer')
      connection.setLocalFingerprint(fingerprintFromSdp(local.sdp))
      await this.options.signaling.send({ negotiationId: message.negotiationId, to: message.from, type: 'answer', payload: { type: local.type, sdp: local.sdp }, expiresAt: message.expiresAt })
    } catch (error) {
      connection.abort(error instanceof Error ? error : new Error(String(error)))
    }
  }
}

class WebRtcConnection implements C.TransportConnection {
  readonly id = `webrtc-${randomUUID()}`
  readonly capabilities = { multiplex: false, dedicated: true } as const
  readonly path: C.ConnectionPathInfo = { kind: 'unknown' }
  readonly closed: Promise<C.CloseInfo>
  readonly pc: RTCPeerConnection
  binding: C.ConnectionBinding
  remoteId: C.DeviceId | undefined
  remoteIdentity!: C.DeviceIdentity
  private readonly provider: WebRtcTransportProvider
  private readonly localIdentity: C.DeviceIdentity
  private readonly localKey: C.IdentityKeyHolder
  private readonly maxBufferedBytes: number
  private bindingLocked: boolean
  private readonly initiator: boolean
  private channel: RTCDataChannel | undefined
  private stream: DataChannelDuplex | undefined
  private streamHandler: C.InboundStreamHandler | undefined
  private pendingOpen: PendingOpen | undefined
  private resolveClosed!: (reason: C.CloseInfo) => void
  private resolveAuthenticated!: () => void
  private rejectAuthenticated!: (error: Error) => void
  private readonly authenticated: Promise<void>
  private authenticatedState = false
  private closing = false
  private readonly inboundController = new AbortController()
  private localNonce = toBase64(randomBytes(18))
  private remoteNonce = ''
  private localFingerprint: string | undefined
  private expectedRemoteFingerprint: string | undefined

  constructor(provider: WebRtcTransportProvider, pc: RTCPeerConnection, channel: RTCDataChannel | undefined, binding: C.ConnectionBinding, localIdentity: C.DeviceIdentity, localKey: C.IdentityKeyHolder, maxBufferedBytes = 1024 * 1024, bindingLocked = true) {
    this.provider = provider
    this.pc = pc
    this.channel = channel
    this.binding = binding
    this.localIdentity = localIdentity
    this.localKey = localKey
    this.maxBufferedBytes = maxBufferedBytes
    this.bindingLocked = bindingLocked
    this.initiator = channel !== undefined
    this.closed = new Promise((resolve) => { this.resolveClosed = resolve })
    this.authenticated = new Promise((resolve, reject) => { this.resolveAuthenticated = resolve; this.rejectAuthenticated = reject })
    this.authenticated.catch(() => {})
    if (channel) this.bindChannel(channel, true)
    pc.connectionStateChange.subscribe((state) => { if (state === 'failed' || state === 'disconnected') this.abort(new NetworkError('CONNECTION_LOST', 'WebRTC connection lost')) })
  }

  attachChannel(channel: RTCDataChannel): void { if (this.channel) return; this.channel = channel; this.bindChannel(channel, false) }
  setLocalFingerprint(fingerprint: string): void { this.localFingerprint = canonicalFingerprint(fingerprint) }
  setExpectedRemoteFingerprint(fingerprint: string): void {
    const canonical = canonicalFingerprint(fingerprint)
    if (this.expectedRemoteFingerprint !== undefined && this.expectedRemoteFingerprint !== canonical) throw new NetworkError('IDENTITY_MISMATCH', 'WebRTC remote fingerprint changed during negotiation')
    this.expectedRemoteFingerprint = canonical
  }
  async waitAuthenticated(signal?: AbortSignal): Promise<void> { return raceAbort(this.authenticated, signal) }
  onStream(handler: C.InboundStreamHandler): C.Dispose { this.streamHandler = handler; return () => { if (this.streamHandler === handler) this.streamHandler = undefined } }
  async openStream(protocol: C.ProtocolId, options?: C.DialOptions): Promise<C.ByteChannel> {
    if (!this.authenticatedState) await raceAbortTimeout(this.authenticated, options?.signal, options?.timeoutMs)
    if (this.stream) throw new NetworkError('CHANNEL_BUSY', 'WebRTC dedicated connection already has a stream')
    this.requireChannel()
    if (options?.signal?.aborted) throw new NetworkError('CANCELLED', 'WebRTC stream opening was cancelled')
    const result = new Promise<C.ByteChannel>((resolve, reject) => {
      const pending: PendingOpen = { resolve, reject, signal: options?.signal }
      this.pendingOpen = pending
      if (options?.timeoutMs !== undefined) pending.timer = setTimeout(() => this.abort(new NetworkError('CONNECT_TIMEOUT', 'WebRTC stream opening timed out')), Math.max(1, options.timeoutMs))
      if (options?.signal) {
        const onAbort = () => this.abort(new NetworkError('CANCELLED', 'WebRTC stream opening was cancelled'))
        pending.onAbort = onAbort
        options.signal.addEventListener('abort', onAbort, { once: true })
      }
    })
    try { this.sendControlFrame({ kind: 'open', protocol }) } catch (error) { this.abort(error instanceof Error ? error : new Error(String(error))) }
    return result
  }
  async close(): Promise<void> { if (this.closing) return this.closed.then(() => undefined); this.closing = true; this.channel?.close(); await this.pc.close(); this.finish({ kind: 'normal' }) }
  abort(error?: Error): void { if (this.closing) return; this.closing = true; const reason = error ?? new NetworkError('CONNECTION_LOST', 'WebRTC connection aborted'); this.clearPendingOpen()?.reject(reason); this.stream?.destroy(reason); void this.pc.close(); this.finish({ kind: 'aborted', error: { code: reason instanceof NetworkError ? reason.code : 'CONNECTION_LOST', message: reason.message } }) }

  private bindChannel(channel: RTCDataChannel, outbound: boolean): void {
    channel.binaryType = 'nodebuffer'
    channel.stateChanged.subscribe((state) => {
      if (state === 'open' && outbound) this.sendHello()
      if (state === 'closed' && !this.closing) this.abort(new NetworkError('CONNECTION_LOST', 'WebRTC data channel closed'))
    })
    channel.onMessage.subscribe((data) => { void this.handleMessage(typeof data === 'string' ? Buffer.from(data) : data) })
    channel.error.subscribe((error) => this.abort(error))
  }
  private sendHello(): void {
    const unsigned = { kind: 'hello' as const, nonce: this.localNonce, id: this.localIdentity.id, publicKey: toBase64(this.localIdentity.publicKey), group: this.binding.group, usage: this.binding.usage, fingerprint: this.requireLocalFingerprint() }
    void this.localKey.sign(Buffer.from(canonical(unsigned))).then((signature) => this.sendControlFrame({ ...unsigned, signature: toBase64(signature) })).catch((error) => this.abort(error instanceof Error ? error : new Error(String(error))))
  }
  private async handleMessage(message: Buffer): Promise<void> {
    if (message.length === 0) return
    if (message.length > MAX_MESSAGE) { this.abort(new NetworkError('RESOURCE_LIMIT', 'WebRTC frame is too large')); return }
    if (message[0] === DATA) {
      if (!this.stream) { this.abort(new NetworkError('FRAME_INVALID', 'WebRTC data arrived before stream admission')); return }
      this.stream.pushData(message.subarray(1))
      return
    }
    if (message[0] !== CONTROL) { this.abort(new NetworkError('FRAME_INVALID', 'Invalid WebRTC frame type')); return }
    let control: Control
    try { control = JSON.parse(message.subarray(1).toString('utf8')) as Control } catch { this.abort(new NetworkError('FRAME_INVALID', 'Invalid WebRTC control frame')); return }
    try {
      if (control.kind === 'hello') return await this.handleHello(control)
      if (control.kind === 'ack') return await this.handleAck(control)
      if (control.kind === 'confirm') return await this.handleConfirm(control)
      if (control.kind === 'accepted') {
        if (!this.initiator || !this.remoteIdentity || this.authenticatedState) throw new NetworkError('FRAME_INVALID', 'Unexpected WebRTC accepted message')
        this.authenticatedState = true
        this.resolveAuthenticated()
        return
      }
      if (control.kind === 'rejected') throw new NetworkError(control.code, control.message)
      if (control.kind === 'open') return this.handleOpen(control.protocol)
      if (control.kind === 'open-ok') return this.handleOpenOk()
      if (control.kind === 'open-reject') {
        if (!this.initiator) throw new NetworkError('FRAME_INVALID', 'Unexpected WebRTC stream rejection')
        const pending = this.clearPendingOpen()
        if (!pending) throw new NetworkError('FRAME_INVALID', 'Unexpected WebRTC stream rejection')
        pending.reject(new NetworkError(control.code, control.message))
        return
      }
      if (control.kind === 'end') {
        if (!this.stream) throw new NetworkError('FRAME_INVALID', 'Unexpected WebRTC stream end')
        this.stream.endReadable()
        return
      }
      throw new NetworkError('FRAME_INVALID', 'Unknown WebRTC control message')
    } catch (error) {
      const failure = error instanceof NetworkError
        ? error
        : new NetworkError('CONNECTION_FAILED', 'WebRTC control frame was rejected', { cause: error })
      if (!this.initiator && !this.authenticatedState && this.channel) {
        try { this.sendControlFrame({ kind: 'rejected', code: failure.code, message: failure.message }) } catch { /* channel is already closing */ }
      }
      this.abort(failure)
    }
  }
  private async handleHello(hello: Hello): Promise<void> {
    if (hello.usage !== 'dedicated' || hello.group.length === 0 || !verifyIdentity(hello.id, hello.publicKey) || !verifySignature(hello.publicKey, canonical({ kind: 'hello', nonce: hello.nonce, id: hello.id, publicKey: hello.publicKey, group: hello.group, usage: hello.usage, fingerprint: hello.fingerprint }), hello.signature)) throw new NetworkError('IDENTITY_MISMATCH', 'Invalid WebRTC identity hello')
    this.verifyRemoteFingerprint(hello.fingerprint)
    if (this.remoteId !== undefined && this.remoteId !== hello.id) throw new NetworkError('IDENTITY_MISMATCH', 'WebRTC hello identity changed during negotiation')
    if (this.bindingLocked && (this.binding.group !== hello.group || this.binding.usage !== hello.usage)) throw new NetworkError('BINDING_REJECTED', 'WebRTC hello binding does not match the negotiated connection')
    this.remoteId = hello.id
    if (!this.bindingLocked) {
      this.binding = { group: hello.group, usage: hello.usage }
      this.bindingLocked = true
    }
    this.remoteIdentity = { id: hello.id, publicKey: fromBase64(hello.publicKey) }
    this.remoteNonce = hello.nonce
    const unsigned = { kind: 'ack' as const, nonce: hello.nonce, remoteNonce: this.localNonce, id: this.localIdentity.id, publicKey: toBase64(this.localIdentity.publicKey), fingerprint: this.requireLocalFingerprint() }
    const signature = await this.localKey.sign(Buffer.from(canonical(unsigned)))
    this.sendControlFrame({ ...unsigned, signature: toBase64(signature) })
  }
  private async handleAck(ack: Ack): Promise<void> {
    if (!this.initiator || this.authenticatedState || !this.remoteId || ack.nonce !== this.localNonce || !verifyIdentity(ack.id, ack.publicKey) || ack.id !== this.remoteId || !verifySignature(ack.publicKey, canonical({ kind: 'ack', nonce: ack.nonce, remoteNonce: ack.remoteNonce, id: ack.id, publicKey: ack.publicKey, fingerprint: ack.fingerprint }), ack.signature)) throw new NetworkError('IDENTITY_MISMATCH', 'Invalid WebRTC identity acknowledgement')
    this.verifyRemoteFingerprint(ack.fingerprint)
    this.remoteIdentity = { id: ack.id, publicKey: fromBase64(ack.publicKey) }
    this.remoteNonce = ack.remoteNonce
    const unsigned = { kind: 'confirm' as const, nonce: this.remoteNonce, remoteNonce: this.localNonce }
    const signature = await this.localKey.sign(Buffer.from(canonical(unsigned)))
    this.sendControlFrame({ ...unsigned, signature: toBase64(signature) })
  }
  private async handleConfirm(confirm: Confirm): Promise<void> {
    if (this.initiator || this.authenticatedState) throw new NetworkError('FRAME_INVALID', 'Unexpected WebRTC identity confirmation')
    const validConfirm = !!this.remoteIdentity && confirm.nonce === this.localNonce && confirm.remoteNonce === this.remoteNonce && verifySignature(toBase64(this.remoteIdentity.publicKey), canonical({ kind: 'confirm', nonce: confirm.nonce, remoteNonce: confirm.remoteNonce }), confirm.signature)
    if (!validConfirm) throw new NetworkError('IDENTITY_MISMATCH', 'Invalid WebRTC identity confirmation')
    const context = this.provider.context
    if (!context) throw new NetworkError('PROVIDER_UNAVAILABLE', 'WebRTC provider is not started')
    try {
      await context.accept(this)
      this.provider.completeInbound(this)
      this.authenticatedState = true
      this.resolveAuthenticated()
      this.sendControlFrame({ kind: 'accepted' })
    } catch (error) {
      const failure = error instanceof NetworkError ? error : new NetworkError('TRUST_DENIED', 'WebRTC connection rejected', { cause: error })
      this.sendControlFrame({ kind: 'rejected', code: failure.code, message: failure.message })
      this.abort(failure)
    }
  }
  private handleOpen(protocol: string): void {
    if (this.initiator) throw new NetworkError('FRAME_INVALID', 'WebRTC dialer cannot accept an inbound stream')
    const handler = this.streamHandler
    if (!this.authenticatedState || !handler || this.stream) { this.sendControlFrame({ kind: 'open-reject', code: 'CHANNEL_BUSY', message: 'WebRTC stream is unavailable' }); return }
    let used = false
    const request: C.InboundStream = { protocol, signal: this.inboundController.signal, accept: async () => { if (used) throw new NetworkError('CHANNEL_BUSY', 'Inbound stream was already handled'); used = true; this.stream = new DataChannelDuplex(this, true); this.sendControlFrame({ kind: 'open-ok' }); return this.stream }, reject: async (error) => { if (used) return; used = true; this.sendControlFrame({ kind: 'open-reject', code: error.code, message: error.message }) } }
    void handler(request)
  }
  private handleOpenOk(): void {
    if (!this.initiator) throw new NetworkError('FRAME_INVALID', 'WebRTC responder cannot acknowledge an outbound stream')
    const pending = this.clearPendingOpen()
    if (!pending) throw new NetworkError('FRAME_INVALID', 'Unexpected WebRTC stream acknowledgement')
    this.stream = new DataChannelDuplex(this, false)
    pending.resolve(this.stream)
  }
  sendControlFrame(control: Control): void { this.requireChannel().send(Buffer.concat([Buffer.from([CONTROL]), Buffer.from(JSON.stringify(control))])) }
  async sendEndFrame(): Promise<void> {
    const channel = this.requireChannel()
    if (channel.bufferedAmount > 0) {
      channel.bufferedAmountLowThreshold = 0
      await new Promise<void>((resolve, reject) => {
        let settled = false
        const dispose = channel.bufferedAmountLow.subscribe(() => {
          if (settled) return
          settled = true
          close.unSubscribe()
          dispose.unSubscribe()
          resolve()
        })
        const close = channel.stateChanged.subscribe((state) => {
          if (settled || state !== 'closed') return
          settled = true
          close.unSubscribe()
          dispose.unSubscribe()
          reject(new NetworkError('CONNECTION_LOST', 'WebRTC data channel closed'))
        })
        if (channel.bufferedAmount === 0) {
          settled = true
          close.unSubscribe()
          dispose.unSubscribe()
          resolve()
        }
      })
    }
    this.sendControlFrame({ kind: 'end' })
  }
  async sendDataFrame(data: Buffer): Promise<void> {
    const channel = this.requireChannel()
    const max = MAX_MESSAGE - 1
    for (let offset = 0; offset < data.length; offset += max) {
      const chunk = data.subarray(offset, offset + max)
      if (chunk.byteLength > this.maxBufferedBytes) throw new NetworkError('RESOURCE_LIMIT', 'WebRTC send buffer limit is smaller than one frame')
      await this.waitForWritable(channel, chunk.byteLength)
      channel.send(Buffer.concat([Buffer.from([DATA]), chunk]))
    }
  }
  maxBufferedBytesForStream(): number { return this.maxBufferedBytes }
  private requireChannel(): RTCDataChannel { if (!this.channel || this.channel.readyState !== 'open') throw new NetworkError('CONNECTION_LOST', 'WebRTC data channel is not open'); return this.channel }
  private async waitForWritable(channel: RTCDataChannel, bytes: number): Promise<void> {
    if (channel.bufferedAmount + bytes <= this.maxBufferedBytes) return
    channel.bufferedAmountLowThreshold = Math.max(0, this.maxBufferedBytes - bytes)
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        low.unSubscribe()
        close.unSubscribe()
        error ? reject(error) : resolve()
      }
      const low = channel.bufferedAmountLow.subscribe(() => {
        if (channel.bufferedAmount + bytes <= this.maxBufferedBytes) finish()
      })
      const close = channel.stateChanged.subscribe((state) => {
        if (state === 'closed') finish(new NetworkError('CONNECTION_LOST', 'WebRTC data channel closed'))
      })
      if (channel.readyState !== 'open') finish(new NetworkError('CONNECTION_LOST', 'WebRTC data channel closed'))
      else if (channel.bufferedAmount + bytes <= this.maxBufferedBytes) finish()
    })
  }
  private clearPendingOpen(): PendingOpen | undefined {
    const pending = this.pendingOpen
    if (!pending) return undefined
    this.pendingOpen = undefined
    if (pending.timer) clearTimeout(pending.timer)
    if (pending.signal && pending.onAbort) pending.signal.removeEventListener('abort', pending.onAbort)
    return pending
  }
  private finish(reason: C.CloseInfo): void {
    this.inboundController.abort()
    if (!this.authenticatedState) this.rejectAuthenticated(new NetworkError(reason.kind === 'aborted' ? reason.error.code : 'CONNECTION_LOST', reason.kind === 'aborted' ? reason.error.message : 'WebRTC connection closed'))
    this.clearPendingOpen()?.reject(new NetworkError('CONNECTION_LOST', 'WebRTC connection closed'))
    this.provider.remove(this)
    this.resolveClosed(reason)
  }

  private requireLocalFingerprint(): string {
    if (this.localFingerprint === undefined) throw new NetworkError('IDENTITY_MISMATCH', 'WebRTC local DTLS fingerprint is unavailable')
    return this.localFingerprint
  }

  private verifyRemoteFingerprint(fingerprint: string): void {
    const canonical = canonicalFingerprint(fingerprint)
    if (this.expectedRemoteFingerprint === undefined || canonical !== this.expectedRemoteFingerprint) throw new NetworkError('IDENTITY_MISMATCH', 'WebRTC identity fingerprint does not match the negotiated SDP')
    const certificate = this.pc.dtlsTransports.map((transport) => transport.dtls?.remoteCertificate).find((value): value is Buffer => value !== undefined)
    if (certificate === undefined || !matchesCertificateFingerprint(certificate, canonical)) throw new NetworkError('IDENTITY_MISMATCH', 'WebRTC DTLS certificate does not match the negotiated SDP fingerprint')
  }
}

class DataChannelDuplex extends Duplex {
  private readonly connection: WebRtcConnection
  constructor(connection: WebRtcConnection, _inbound: boolean) {
    super({
      read() {},
      write(chunk, _encoding, callback) {
        void connection.sendDataFrame(Buffer.from(chunk)).then(() => callback(), (error) => callback(error instanceof Error ? error : new Error(String(error))))
      },
      final(callback) {
        void connection.sendEndFrame().then(() => callback(), (error) => callback(error instanceof Error ? error : new Error(String(error))))
      },
    })
    this.connection = connection
  }
  pushData(chunk: Uint8Array): void {
    if (this.readableEnded) return
    const value = Buffer.from(chunk)
    if (this.readableLength + value.byteLength > this.connection.maxBufferedBytesForStream()) {
      this.destroy(new NetworkError('RESOURCE_LIMIT', 'WebRTC receive buffer limit exceeded'))
      return
    }
    this.push(value)
  }
  endReadable(): void { this.push(null) }
}

function canonical(value: object): string { return JSON.stringify(value, Object.keys(value).sort()) }
function fingerprintFromSdp(sdp: string): string {
  try {
    const description = SessionDescription.parse(sdp)
    const fingerprints = [...description.dtlsFingerprints, ...(description.media[0]?.dtlsParams?.fingerprints ?? [])]
    const fingerprint = fingerprints[0]
    if (!fingerprint) throw new Error('SDP has no DTLS fingerprint')
    return canonicalFingerprint(`${fingerprint.algorithm}:${fingerprint.value}`)
  } catch (error) {
    throw new NetworkError('FRAME_INVALID', 'WebRTC SDP does not contain a valid DTLS fingerprint', { cause: error })
  }
}
function canonicalFingerprint(value: string): string {
  const separator = value.indexOf(':')
  if (separator <= 0) throw new NetworkError('FRAME_INVALID', 'WebRTC DTLS fingerprint is invalid')
  const algorithm = value.slice(0, separator).toLowerCase().replace(/^sha(\d+)$/, 'sha-$1')
  if (algorithm !== 'sha-256' && algorithm !== 'sha-384' && algorithm !== 'sha-512') throw new NetworkError('FRAME_INVALID', 'WebRTC DTLS fingerprint algorithm is unsupported')
  const digest = value.slice(separator + 1).replace(/:/g, '').toLowerCase()
  const size = algorithm === 'sha-256' ? 64 : algorithm === 'sha-384' ? 96 : 128
  if (!new RegExp(`^[0-9a-f]{${size}}$`).test(digest)) throw new NetworkError('FRAME_INVALID', 'WebRTC DTLS fingerprint value is invalid')
  return `${algorithm}:${digest}`
}
function matchesCertificateFingerprint(certificate: Buffer, fingerprint: string): boolean {
  const separator = fingerprint.indexOf(':')
  if (separator <= 0) return false
  const algorithm = fingerprint.slice(0, separator).replace('-', '')
  try { return createHash(algorithm).update(certificate).digest('hex') === fingerprint.slice(separator + 1) } catch { return false }
}
function isWebRtcEndpointAddress(value: unknown): value is WebRtcEndpointAddress {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (record.signaling === undefined || typeof record.signaling === 'string')
    && (record.peerRef === undefined || (typeof record.peerRef === 'string' && /^[0-9a-f]{64}$/.test(record.peerRef)))
}
function verifyIdentity(id: string, encoded: string): boolean { try { const key = fromBase64(encoded); return key.length === 32 && deriveDeviceId(key) === id } catch { return false } }
function verifySignature(encoded: string, text: string, encodedSignature: string): boolean { try { const key = createPublicKey({ key: Buffer.from([...SPKI_PREFIX, ...fromBase64(encoded)]), format: 'der', type: 'spki' }); return verify(null, Buffer.from(text), key, fromBase64(encodedSignature)) } catch { return false } }
function toBase64(value: Uint8Array): string { return Buffer.from(value).toString('base64url') }
function fromBase64(value: string): Uint8Array { return Uint8Array.from(Buffer.from(value, 'base64url')) }
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> { if (!signal) return promise; if (signal.aborted) return Promise.reject(new NetworkError('CANCELLED', 'WebRTC operation was cancelled')); return new Promise<T>((resolve, reject) => { const abort = () => { cleanup(); reject(new NetworkError('CANCELLED', 'WebRTC operation was cancelled')) }; const cleanup = () => signal.removeEventListener('abort', abort); signal.addEventListener('abort', abort, { once: true }); promise.then((value) => { cleanup(); resolve(value) }, (error) => { cleanup(); reject(error) }) }) }
function raceAbortTimeout<T>(promise: Promise<T>, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
  if (timeoutMs === undefined) return raceAbort(promise, signal)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs))
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true })
  return raceAbort(promise, controller.signal).catch((error) => {
    if (controller.signal.aborted && !signal?.aborted) throw new NetworkError('CONNECT_TIMEOUT', 'WebRTC stream operation timed out', { cause: error })
    throw error
  }).finally(() => clearTimeout(timer))
}
