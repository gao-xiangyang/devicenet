import { createLogger, errorCode } from '../../../internal/logger.js'
const log = createLogger('transport:webrtc')
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto'
import { Duplex } from 'node:stream'
import { RTCPeerConnection, SessionDescription, type RTCDataChannel, type RTCPeerConnectionConfig } from 'werift'
import type * as C from '../../../contracts/index.js'
import { DNError } from '../../../errors.js'
import { deriveDeviceId } from '../../../internal/identity.js'
import type { DNSignalingExchange, DNSignalingMessage } from '../../../utilities/signaling/types.js'

const SPKI_PREFIX = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
const MAX_MESSAGE = 64 * 1024
const CONTROL = 0
const DATA = 1
const CONTROL_CHANNEL_LABEL = 'devicenet-control-v1'
const BUSINESS_CHANNEL_LABEL = 'devicenet-channel-v1'

export interface DNWebRTCEndpointAddress { readonly signaling?: string; readonly peerRef?: C.DeviceId }
export interface DNWebRTCTransportProviderOptions {
  readonly name: string
  readonly type: C.TransportType
  readonly signaling: DNSignalingExchange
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
type Control = Hello | Ack | Confirm | { kind: 'accepted' } | { kind: 'rejected'; code: C.DNErrorCode; message: string } | { kind: 'open'; protocol: string } | { kind: 'open-ok' } | { kind: 'open-reject'; code: C.DNErrorCode; message: string } | { kind: 'end' }
type PendingOpen = { resolve: (stream: C.DNChannelIO) => void; reject: (error: Error) => void; signal?: AbortSignal; onAbort?: () => void; timer?: ReturnType<typeof setTimeout>; protocol?: string }
type BusinessState = { readonly channel: RTCDataChannel; stream?: DNWebRTCChannelIO; pending?: PendingOpen; opened: boolean; localEnded: boolean; remoteEnded: boolean }

export class DNWebRTCTransportProvider implements C.DNTransportProvider {
  readonly name: string
  readonly type: C.TransportType
  readonly capabilities: C.DNTransportCapabilities = { multiplex: true, dedicated: true }
  private readonly options: DNWebRTCTransportProviderOptions
  context: C.DNTransportContext | undefined
  private disposeSignaling: C.Dispose | undefined
  private readonly connections = new Set<DNWebRTCConnection>()
  private readonly pending = new Map<string, DNWebRTCConnection>()
  private readonly inboundPending = new Map<string, { connection: DNWebRTCConnection; timer: ReturnType<typeof setTimeout> }>()
  private endpointDispose: C.Dispose | undefined

  constructor(options: DNWebRTCTransportProviderOptions) {
    this.options = options
    this.name = options.name
    this.type = options.type
  }

  canDial(endpoint: C.DNDeviceEndpoint): boolean {
    if (endpoint.transport !== this.type || !isWebRtcEndpointAddress(endpoint.address)) return false
    const signaling = (endpoint.address as DNWebRTCEndpointAddress).signaling
    return signaling === undefined || signaling === (this.options.signalingName ?? 'manual')
  }

  start(context: C.DNTransportContext): void {
    log.info('provider.start')
    if (this.context) return
    this.context = context
    this.options.signaling.configure?.(context.localIdentity, context.localKey)
    this.endpointDispose = context.publishEndpoints([{ transport: this.type, address: { signaling: this.options.signalingName ?? 'manual', peerRef: context.localIdentity.id } }])
    this.disposeSignaling = this.options.signaling.subscribe((message) => this.handleSignal(message))
  }

  async stop(): Promise<void> {
    log.info('provider.stop')
    await this.disposeSignaling?.()
    this.disposeSignaling = undefined
    this.endpointDispose?.()
    this.endpointDispose = undefined
    this.context = undefined
    for (const pending of this.inboundPending.values()) {
      clearTimeout(pending.timer)
      pending.connection.abort(new DNError('PROVIDER_UNAVAILABLE', 'WebRTC provider stopped'))
    }
    this.inboundPending.clear()
    const connections = [...this.connections]
    this.connections.clear()
    await Promise.all(connections.map((connection) => connection.close()))
    this.pending.clear()
  }

  async dial(endpoint: C.DNDeviceEndpoint, context: C.DNTransportDialContext): Promise<C.DNTransportConnection> {
    log.info('dial.start peer=%s', context.expectedPeer)
    if (!this.context) throw new DNError('PROVIDER_UNAVAILABLE', 'WebRTC provider is not started')
    if (!this.canDial(endpoint)) throw new DNError('ENDPOINT_INVALID', 'WebRTC endpoint is invalid')
    const peerRef = (endpoint.address as DNWebRTCEndpointAddress).peerRef
    if (peerRef !== undefined && peerRef !== context.expectedPeer) throw new DNError('IDENTITY_MISMATCH', 'WebRTC endpoint peer does not match the expected device')
    const negotiationId = randomUUID()
    const pc = this.createPeerConnection()
    const channel = pc.createDataChannel(CONTROL_CHANNEL_LABEL, { ordered: true })
    const connection = new DNWebRTCConnection(this, pc, channel, context.binding, context.localIdentity, this.context.localKey, this.options.maxBufferedBytes)
    pc.onDataChannel.subscribe((businessChannel) => connection.attachChannel(businessChannel))
    connection.remoteId = context.expectedPeer
    this.connections.add(connection)
    this.pending.set(negotiationId, connection)
    const timer = setTimeout(() => connection.abort(new DNError('CONNECT_TIMEOUT', 'WebRTC dial timed out')), Math.max(1, Math.min(context.timeoutMs ?? this.options.dialTimeoutMs ?? 15_000, this.options.dialTimeoutMs ?? 15_000)))
    const removeAbort = () => context.signal?.removeEventListener('abort', onAbort)
    const onAbort = () => connection.abort(new DNError('CANCELLED', 'WebRTC dial was cancelled'))
    context.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      const local = pc.localDescription
      if (!local) throw new DNError('CONNECTION_FAILED', 'WebRTC did not produce a local description')
      connection.setLocalFingerprint(fingerprintFromSdp(local.sdp))
      log.debug('signal.offer negotiation=%j', negotiationId)
      await this.options.signaling.send({ negotiationId, to: context.expectedPeer, type: 'offer', payload: { type: local.type, sdp: local.sdp }, expiresAt: Date.now() + (this.options.dialTimeoutMs ?? 15_000) }, context.signal)
      await connection.waitAuthenticated(context.signal)
      this.pending.delete(negotiationId)
      return connection
    } catch (error) {
      this.pending.delete(negotiationId)
      void this.options.signaling.send({ negotiationId, to: context.expectedPeer, type: 'cancel', payload: null, expiresAt: Date.now() + 5_000 }).catch(() => {})
      connection.abort(error instanceof Error ? error : new Error(String(error)))
      throw error instanceof DNError ? error : new DNError('CONNECTION_FAILED', 'WebRTC dial failed', { cause: error })
    } finally {
      clearTimeout(timer)
      removeAbort()
    }
  }

  remove(connection: DNWebRTCConnection): void {
    this.connections.delete(connection)
    this.completeInbound(connection)
  }
  /** Ends the short-lived offer/answer admission deadline once Core has accepted the connection. */
  completeInbound(connection: DNWebRTCConnection): void {
    for (const [negotiationId, pending] of this.inboundPending) {
      if (pending.connection !== connection) continue
      clearTimeout(pending.timer)
      this.inboundPending.delete(negotiationId)
    }
  }
  private createPeerConnection(): RTCPeerConnection { return new RTCPeerConnection({ iceServers: this.options.iceServers ?? [], iceUseDefaultStunServer: false, iceUseIpv6: false, ...(this.options.iceInterfaceAddresses === undefined ? {} : { iceInterfaceAddresses: this.options.iceInterfaceAddresses }) }) }

  private async handleSignal(message: DNSignalingMessage): Promise<void> {
    log.debug('signal.receive type=%s negotiation=%j', message.type, message.negotiationId)
    const context = this.context
    if (!context || message.to !== context.localIdentity.id) return
    if (message.expiresAt <= Date.now()) return
    if (message.type === 'cancel') {
      const pending = this.pending.get(message.negotiationId) ?? this.inboundPending.get(message.negotiationId)?.connection
      if (pending && pending.remoteId === message.from) pending.abort(new DNError('CANCELLED', 'WebRTC negotiation cancelled'))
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
    const connection = new DNWebRTCConnection(this, pc, undefined, { group: 'default', usage: 'dedicated' }, context.localIdentity, context.localKey, this.options.maxBufferedBytes, false)
    connection.remoteId = message.from
    this.connections.add(connection)
    const negotiationTimeout = Math.max(1, Math.min(message.expiresAt - Date.now(), this.options.dialTimeoutMs ?? 15_000))
    const pendingTimer = setTimeout(() => {
      connection.abort(new DNError('CONNECT_TIMEOUT', 'WebRTC negotiation timed out'))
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
      if (!local) throw new DNError('CONNECTION_FAILED', 'WebRTC did not produce an answer')
      connection.setLocalFingerprint(fingerprintFromSdp(local.sdp))
      log.debug('signal.answer negotiation=%j', message.negotiationId)
      await this.options.signaling.send({ negotiationId: message.negotiationId, to: message.from, type: 'answer', payload: { type: local.type, sdp: local.sdp }, expiresAt: message.expiresAt })
    } catch (error) {
      connection.abort(error instanceof Error ? error : new Error(String(error)))
    }
  }
}

class DNWebRTCConnection implements C.DNTransportConnection {
  readonly id = `webrtc-${randomUUID()}`
  readonly capabilities = { multiplex: true, dedicated: true } as const
  readonly path: C.DNConnectionPathInfo = { kind: 'unknown' }
  readonly closed: Promise<C.CloseInfo>
  readonly pc: RTCPeerConnection
  binding: C.DNConnectionBinding
  remoteId: C.DeviceId | undefined
  remoteIdentity!: C.DNDeviceIdentity
  private readonly provider: DNWebRTCTransportProvider
  private readonly localIdentity: C.DNDeviceIdentity
  private readonly localKey: C.DNIdentityKeyHolder
  private readonly maxBufferedBytes: number
  private bindingLocked: boolean
  private readonly initiator: boolean
  private controlChannel: RTCDataChannel | undefined
  private readonly businessChannels = new Map<RTCDataChannel, BusinessState>()
  private streamHandler: C.DNInboundChannelHandler | undefined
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

  constructor(provider: DNWebRTCTransportProvider, pc: RTCPeerConnection, channel: RTCDataChannel | undefined, binding: C.DNConnectionBinding, localIdentity: C.DNDeviceIdentity, localKey: C.DNIdentityKeyHolder, maxBufferedBytes = 1024 * 1024, bindingLocked = true) {
    this.provider = provider
    this.pc = pc
    this.controlChannel = channel
    this.binding = binding
    this.localIdentity = localIdentity
    this.localKey = localKey
    this.maxBufferedBytes = maxBufferedBytes
    this.bindingLocked = bindingLocked
    this.initiator = channel !== undefined
    this.closed = new Promise((resolve) => { this.resolveClosed = resolve })
    this.authenticated = new Promise((resolve, reject) => { this.resolveAuthenticated = resolve; this.rejectAuthenticated = reject })
    this.authenticated.catch(() => {})
    if (channel) this.bindControlChannel(channel, true)
    pc.connectionStateChange.subscribe((state) => { log.info('peerConnection.state id=%s state=%s', this.id, state); if (state === 'failed' || state === 'disconnected') this.abort(new DNError('CONNECTION_LOST', 'WebRTC connection lost')) })
  }

  attachChannel(channel: RTCDataChannel): void {
    if (channel.label === CONTROL_CHANNEL_LABEL) {
      if (this.controlChannel) { channel.close(); this.abort(new DNError('FRAME_INVALID', 'Duplicate WebRTC control channel')); return }
      this.controlChannel = channel
      this.bindControlChannel(channel, false)
      return
    }
    if (channel.label !== BUSINESS_CHANNEL_LABEL || this.closing || !this.authenticatedState) { channel.close(); return }
    this.businessChannels.set(channel, { channel, opened: false, localEnded: false, remoteEnded: false })
    this.attachBusinessChannel(channel, false)
  }

  setLocalFingerprint(fingerprint: string): void { this.localFingerprint = canonicalFingerprint(fingerprint) }
  setExpectedRemoteFingerprint(fingerprint: string): void {
    const canonical = canonicalFingerprint(fingerprint)
    if (this.expectedRemoteFingerprint !== undefined && this.expectedRemoteFingerprint !== canonical) throw new DNError('IDENTITY_MISMATCH', 'WebRTC remote fingerprint changed during negotiation')
    this.expectedRemoteFingerprint = canonical
  }
  async waitAuthenticated(signal?: AbortSignal): Promise<void> { return raceAbort(this.authenticated, signal) }
  onChannel(handler: C.DNInboundChannelHandler): C.Dispose { this.streamHandler = handler; return () => { if (this.streamHandler === handler) this.streamHandler = undefined } }

  async openChannel(protocol: C.ProtocolId, options?: C.DialOptions): Promise<C.DNChannelIO> {
    if (!this.authenticatedState) await raceAbortTimeout(this.authenticated, options?.signal, options?.timeoutMs)
    if (options?.signal?.aborted) throw new DNError('CANCELLED', 'WebRTC stream opening was cancelled')
    if (this.binding.usage === 'dedicated' && this.businessChannels.size > 0) throw new DNError('CHANNEL_BUSY', 'WebRTC dedicated connection already has a stream')
    const channel = this.pc.createDataChannel(BUSINESS_CHANNEL_LABEL, { ordered: true })
    const state: BusinessState = { channel, opened: false, localEnded: false, remoteEnded: false }
    this.businessChannels.set(channel, state)
    const result = new Promise<C.DNChannelIO>((resolve, reject) => {
      const pending: PendingOpen = { resolve, reject, signal: options?.signal, protocol }
      state.pending = pending
      if (options?.timeoutMs !== undefined) pending.timer = setTimeout(() => this.closeBusinessChannel(channel, new DNError('CONNECT_TIMEOUT', 'WebRTC stream opening timed out')), Math.max(1, options.timeoutMs))
      if (options?.signal) {
        const onAbort = () => this.closeBusinessChannel(channel, new DNError('CANCELLED', 'WebRTC stream opening was cancelled'))
        pending.onAbort = onAbort
        options.signal.addEventListener('abort', onAbort, { once: true })
      }
      this.attachBusinessChannel(channel, true)
    })
    return result
  }

  async close(): Promise<void> {
    if (this.closing) return this.closed.then(() => undefined)
    this.closing = true
    this.controlChannel?.close()
    for (const state of this.businessChannels.values()) state.channel.close()
    await this.pc.close()
    this.finish({ kind: 'normal' })
  }

  abort(error?: Error): void {
    if (this.closing) return
    this.closing = true
    const reason = error ?? new DNError('CONNECTION_LOST', 'WebRTC connection aborted')
    for (const state of this.businessChannels.values()) {
      this.clearPending(state)?.reject(reason)
      state.stream?.destroy(reason)
      state.channel.close()
    }
    this.controlChannel?.close()
    void this.pc.close()
    this.finish({ kind: 'aborted', error: { code: reason instanceof DNError ? reason.code : 'CONNECTION_LOST', message: reason.message } })
  }

  private bindControlChannel(channel: RTCDataChannel, outbound: boolean): void {
    channel.binaryType = 'nodebuffer'
    channel.stateChanged.subscribe((state) => {
      if (state === 'open' && outbound) this.sendHello()
      if (state === 'closed' && !this.closing) this.abort(new DNError('CONNECTION_LOST', 'WebRTC control channel closed'))
    })
    channel.onMessage.subscribe((data) => { void this.handleControlMessage(typeof data === 'string' ? Buffer.from(data) : data) })
    channel.error.subscribe((error) => this.abort(error))
  }

  private attachBusinessChannel(channel: RTCDataChannel, outbound: boolean): void {
    const state = this.businessChannels.get(channel)
    if (!state) return
    channel.binaryType = 'nodebuffer'
    channel.stateChanged.subscribe((status) => {
      if (status === 'open' && outbound && state.pending?.protocol) this.sendBusinessControl(channel, { kind: 'open', protocol: state.pending.protocol })
      if (status === 'closed' && !this.closing) {
        const current = this.businessChannels.get(channel)
        if (current?.localEnded && current.remoteEnded) this.finishBusinessNormally(channel)
        else this.closeBusinessChannel(channel, new DNError('CONNECTION_LOST', 'WebRTC business channel closed'))
      }
    })
    channel.onMessage.subscribe((data) => { void this.handleBusinessMessage(channel, typeof data === 'string' ? Buffer.from(data) : data) })
    channel.error.subscribe((error) => this.closeBusinessChannel(channel, error))
  }

  private sendHello(): void {
    const unsigned = { kind: 'hello' as const, nonce: this.localNonce, id: this.localIdentity.id, publicKey: toBase64(this.localIdentity.publicKey), group: this.binding.group, usage: this.binding.usage, fingerprint: this.requireLocalFingerprint() }
    void this.localKey.sign(Buffer.from(canonical(unsigned))).then((signature) => this.sendControlFrame({ ...unsigned, signature: toBase64(signature) })).catch((error) => this.abort(error instanceof Error ? error : new Error(String(error))))
  }

  private async handleControlMessage(message: Buffer): Promise<void> {
    if (message.length === 0) return
    if (message.length > MAX_MESSAGE) { this.abort(new DNError('RESOURCE_LIMIT', 'WebRTC frame is too large')); return }
    if (message[0] === DATA) { this.abort(new DNError('FRAME_INVALID', 'Business data arrived on WebRTC control channel')); return }
    if (message[0] !== CONTROL) { this.abort(new DNError('FRAME_INVALID', 'Invalid WebRTC frame type')); return }
    let control: Control
    try { control = JSON.parse(message.subarray(1).toString('utf8')) as Control } catch { this.abort(new DNError('FRAME_INVALID', 'Invalid WebRTC control frame')); return }
    try {
      if (control.kind === 'hello') return await this.handleHello(control)
      if (control.kind === 'ack') return await this.handleAck(control)
      if (control.kind === 'confirm') return await this.handleConfirm(control)
      if (control.kind === 'accepted') {
        if (!this.initiator || !this.remoteIdentity || this.authenticatedState) throw new DNError('FRAME_INVALID', 'Unexpected WebRTC accepted message')
        this.authenticatedState = true
        log.info('handshake.accepted id=%s', this.id)
      this.resolveAuthenticated()
        return
      }
      if (control.kind === 'rejected') throw new DNError(control.code, control.message)
      if (control.kind === 'open' || control.kind === 'open-ok' || control.kind === 'open-reject' || control.kind === 'end') throw new DNError('FRAME_INVALID', 'Business control arrived on WebRTC control channel')
      throw new DNError('FRAME_INVALID', 'Unknown WebRTC control message')
    } catch (error) {
      const failure = error instanceof DNError ? error : new DNError('CONNECTION_FAILED', 'WebRTC control frame was rejected', { cause: error })
      if (!this.initiator && !this.authenticatedState && this.controlChannel) {
        try { this.sendControlFrame({ kind: 'rejected', code: failure.code, message: failure.message }) } catch { /* channel is already closing */ }
      }
      this.abort(failure)
    }
  }

  private async handleBusinessMessage(channel: RTCDataChannel, message: Buffer): Promise<void> {
    const state = this.businessChannels.get(channel)
    if (!state || message.length === 0) return
    if (message.length > MAX_MESSAGE) { this.closeBusinessChannel(channel, new DNError('RESOURCE_LIMIT', 'WebRTC frame is too large')); return }
    if (message[0] === DATA) { if (state.stream) state.stream.pushData(message.subarray(1)); else this.closeBusinessChannel(channel, new DNError('FRAME_INVALID', 'WebRTC data arrived before stream admission')); return }
    if (message[0] !== CONTROL) { this.closeBusinessChannel(channel, new DNError('FRAME_INVALID', 'Invalid WebRTC business frame')); return }
    let control: Control
    try { control = JSON.parse(message.subarray(1).toString('utf8')) as Control } catch { this.closeBusinessChannel(channel, new DNError('FRAME_INVALID', 'Invalid WebRTC business control')); return }
    if (control.kind === 'open') return this.handleOpen(channel, control.protocol)
    if (control.kind === 'open-ok') {
      const pending = this.clearPending(state)
      if (!pending) { this.closeBusinessChannel(channel, new DNError('FRAME_INVALID', 'Unexpected WebRTC stream acknowledgement')); return }
      state.opened = true
      state.stream = new DNWebRTCChannelIO(channel, this.maxBufferedBytes, () => this.markLocalEnd(channel))
      pending.resolve(state.stream)
      return
    }
    if (control.kind === 'open-reject') {
      const pending = this.clearPending(state)
      if (pending) pending.reject(new DNError(control.code, control.message))
      this.closeBusinessChannel(channel, new DNError(control.code, control.message))
      return
    }
    if (control.kind === 'end') { state.remoteEnded = true; state.stream?.endReadable(); if (state.localEnded) this.finishBusinessNormally(channel); return }
    this.closeBusinessChannel(channel, new DNError('FRAME_INVALID', 'Invalid WebRTC business control'))
  }

  private async handleHello(hello: Hello): Promise<void> {
    log.debug('handshake.hello id=%s', this.id)
    if ((hello.usage !== 'dedicated' && hello.usage !== 'shared') || hello.group.length === 0 || !verifyIdentity(hello.id, hello.publicKey) || !verifySignature(hello.publicKey, canonical({ kind: 'hello', nonce: hello.nonce, id: hello.id, publicKey: hello.publicKey, group: hello.group, usage: hello.usage, fingerprint: hello.fingerprint }), hello.signature)) throw new DNError('IDENTITY_MISMATCH', 'Invalid WebRTC identity hello')
    this.verifyRemoteFingerprint(hello.fingerprint)
    if (this.remoteId !== undefined && this.remoteId !== hello.id) throw new DNError('IDENTITY_MISMATCH', 'WebRTC hello identity changed during negotiation')
    if (this.bindingLocked && (this.binding.group !== hello.group || this.binding.usage !== hello.usage)) throw new DNError('BINDING_REJECTED', 'WebRTC hello binding does not match the negotiated connection')
    this.remoteId = hello.id
    if (!this.bindingLocked) { this.binding = { group: hello.group, usage: hello.usage }; this.bindingLocked = true }
    this.remoteIdentity = { id: hello.id, publicKey: fromBase64(hello.publicKey) }
    this.remoteNonce = hello.nonce
    const unsigned = { kind: 'ack' as const, nonce: hello.nonce, remoteNonce: this.localNonce, id: this.localIdentity.id, publicKey: toBase64(this.localIdentity.publicKey), fingerprint: this.requireLocalFingerprint() }
    const signature = await this.localKey.sign(Buffer.from(canonical(unsigned)))
    this.sendControlFrame({ ...unsigned, signature: toBase64(signature) })
  }

  private async handleAck(ack: Ack): Promise<void> {
    log.debug('handshake.ack id=%s', this.id)
    if (!this.initiator || this.authenticatedState || !this.remoteId || ack.nonce !== this.localNonce || !verifyIdentity(ack.id, ack.publicKey) || ack.id !== this.remoteId || !verifySignature(ack.publicKey, canonical({ kind: 'ack', nonce: ack.nonce, remoteNonce: ack.remoteNonce, id: ack.id, publicKey: ack.publicKey, fingerprint: ack.fingerprint }), ack.signature)) throw new DNError('IDENTITY_MISMATCH', 'Invalid WebRTC identity acknowledgement')
    this.verifyRemoteFingerprint(ack.fingerprint)
    this.remoteIdentity = { id: ack.id, publicKey: fromBase64(ack.publicKey) }
    this.remoteNonce = ack.remoteNonce
    const unsigned = { kind: 'confirm' as const, nonce: this.remoteNonce, remoteNonce: this.localNonce }
    const signature = await this.localKey.sign(Buffer.from(canonical(unsigned)))
    this.sendControlFrame({ ...unsigned, signature: toBase64(signature) })
  }

  private async handleConfirm(confirm: Confirm): Promise<void> {
    log.debug('handshake.confirm id=%s', this.id)
    if (this.initiator || this.authenticatedState) throw new DNError('FRAME_INVALID', 'Unexpected WebRTC identity confirmation')
    const validConfirm = !!this.remoteIdentity && confirm.nonce === this.localNonce && confirm.remoteNonce === this.remoteNonce && verifySignature(toBase64(this.remoteIdentity.publicKey), canonical({ kind: 'confirm', nonce: confirm.nonce, remoteNonce: confirm.remoteNonce }), confirm.signature)
    if (!validConfirm) throw new DNError('IDENTITY_MISMATCH', 'Invalid WebRTC identity confirmation')
    const context = this.provider.context
    if (!context) throw new DNError('PROVIDER_UNAVAILABLE', 'WebRTC provider is not started')
    try {
      await context.accept(this)
      this.provider.completeInbound(this)
      this.authenticatedState = true
      log.info('handshake.accepted id=%s', this.id)
      this.resolveAuthenticated()
      this.sendControlFrame({ kind: 'accepted' })
    } catch (error) {
      const failure = error instanceof DNError ? error : new DNError('TRUST_DENIED', 'WebRTC connection rejected', { cause: error })
      this.sendControlFrame({ kind: 'rejected', code: failure.code, message: failure.message })
      this.abort(failure)
    }
  }

  private handleOpen(channel: RTCDataChannel, protocol: string): void {
    log.debug('channel.open.inbound id=%s protocol=%j', this.id, protocol)
    const state = this.businessChannels.get(channel)
    const handler = this.streamHandler
    if (!state || !this.authenticatedState || !handler || state.opened) { this.sendBusinessControl(channel, { kind: 'open-reject', code: 'CHANNEL_BUSY', message: 'WebRTC stream is unavailable' }); return }
    let used = false
    const request: C.DNInboundChannel = {
      protocol,
      signal: this.inboundController.signal,
      accept: async () => { if (used) throw new DNError('CHANNEL_BUSY', 'Inbound stream was already handled'); used = true; state.opened = true; state.stream = new DNWebRTCChannelIO(channel, this.maxBufferedBytes, () => this.markLocalEnd(channel)); this.sendBusinessControl(channel, { kind: 'open-ok' }); return state.stream },
      reject: async (error) => { if (used) return; used = true; this.sendBusinessControl(channel, { kind: 'open-reject', code: error.code, message: error.message }); this.closeBusinessChannel(channel, new DNError(error.code, error.message)) },
    }
    void handler(request)
  }

  sendControlFrame(control: Control): void { log.debug('control.send id=%s kind=%j', this.id, control.kind); this.requireControlChannel().send(Buffer.concat([Buffer.from([CONTROL]), Buffer.from(JSON.stringify(control))])) }
  private sendBusinessControl(channel: RTCDataChannel, control: Control): void { log.debug('channel.control.send id=%s kind=%j', this.id, control.kind); if (channel.readyState !== 'open') throw new DNError('CONNECTION_LOST', 'WebRTC business channel is not open'); channel.send(Buffer.concat([Buffer.from([CONTROL]), Buffer.from(JSON.stringify(control))])) }
  private requireControlChannel(): RTCDataChannel { if (!this.controlChannel || this.controlChannel.readyState !== 'open') throw new DNError('CONNECTION_LOST', 'WebRTC control channel is not open'); return this.controlChannel }
  private clearPending(state: BusinessState): PendingOpen | undefined { const pending = state.pending; if (!pending) return undefined; state.pending = undefined; if (pending.timer) clearTimeout(pending.timer); if (pending.signal && pending.onAbort) pending.signal.removeEventListener('abort', pending.onAbort); return pending }
  private markLocalEnd(channel: RTCDataChannel): void { const state = this.businessChannels.get(channel); if (!state) return; state.localEnded = true; if (state.remoteEnded) this.finishBusinessNormally(channel) }
  private finishBusinessNormally(channel: RTCDataChannel): void { const state = this.businessChannels.get(channel); if (!state) return; this.businessChannels.delete(channel); state.stream?.endReadable(); if (channel.readyState !== 'closed') channel.close() }
  private closeBusinessChannel(channel: RTCDataChannel, reason: Error): void { log.error('channel.abort id=%s code=%s', this.id, errorCode(reason)); const state = this.businessChannels.get(channel); if (!state) return; this.businessChannels.delete(channel); this.clearPending(state)?.reject(reason); state.stream?.destroy(reason); if (channel.readyState !== 'closed') channel.close() }

  private finish(reason: C.CloseInfo): void {
    log.info('connection.finish id=%s kind=%s code=%s', this.id, reason.kind, reason.kind === 'aborted' ? reason.error.code : '-')
    this.inboundController.abort()
    if (!this.authenticatedState) this.rejectAuthenticated(new DNError(reason.kind === 'aborted' ? reason.error.code : 'CONNECTION_LOST', reason.kind === 'aborted' ? reason.error.message : 'WebRTC connection closed'))
    const failure = new DNError(reason.kind === 'aborted' ? reason.error.code : 'CONNECTION_LOST', reason.kind === 'aborted' ? reason.error.message : 'WebRTC connection closed')
    for (const state of this.businessChannels.values()) {
      this.clearPending(state)?.reject(failure)
      state.stream?.destroy(failure)
      if (state.channel.readyState !== 'closed') state.channel.close()
    }
    this.businessChannels.clear()
    this.provider.remove(this)
    this.resolveClosed(reason)
  }

  private requireLocalFingerprint(): string { if (this.localFingerprint === undefined) throw new DNError('IDENTITY_MISMATCH', 'WebRTC local DTLS fingerprint is unavailable'); return this.localFingerprint }
  private verifyRemoteFingerprint(fingerprint: string): void {
    const canonical = canonicalFingerprint(fingerprint)
    if (this.expectedRemoteFingerprint === undefined || canonical !== this.expectedRemoteFingerprint) throw new DNError('IDENTITY_MISMATCH', 'WebRTC identity fingerprint does not match the negotiated SDP')
    const certificate = this.pc.dtlsTransports.map((transport) => transport.dtls?.remoteCertificate).find((value): value is Buffer => value !== undefined)
    if (certificate === undefined || !matchesCertificateFingerprint(certificate, canonical)) throw new DNError('IDENTITY_MISMATCH', 'WebRTC DTLS certificate does not match the negotiated SDP fingerprint')
  }
}

class DNWebRTCChannelIO extends Duplex {
  constructor(private readonly channel: RTCDataChannel, private readonly maxBufferedBytes: number, private readonly onLocalEnd: () => void = () => {}) {
    super({
      read() {},
      write: (chunk, _encoding, callback) => { void sendData(channel, this.maxBufferedBytes, Buffer.from(chunk)).then(() => callback(), (error) => callback(error instanceof Error ? error : new Error(String(error)))) },
      final: (callback) => { void sendEnd(channel, this.maxBufferedBytes).then(() => { this.onLocalEnd(); callback() }, (error) => callback(error instanceof Error ? error : new Error(String(error)))) },
    })
  }
  pushData(chunk: Uint8Array): void { if (this.readableEnded) return; const value = Buffer.from(chunk); if (this.readableLength + value.byteLength > this.maxBufferedBytes) { this.destroy(new DNError('RESOURCE_LIMIT', 'WebRTC receive buffer limit exceeded')); return }; this.push(value) }
  endReadable(): void { this.push(null) }
}

async function sendData(channel: RTCDataChannel, maxBufferedBytes: number, data: Buffer): Promise<void> {
  const max = MAX_MESSAGE - 1
  for (let offset = 0; offset < data.length; offset += max) { const chunk = data.subarray(offset, offset + max); if (chunk.byteLength > maxBufferedBytes) throw new DNError('RESOURCE_LIMIT', 'WebRTC send buffer limit is smaller than one frame'); await waitForWritable(channel, maxBufferedBytes, chunk.byteLength); channel.send(Buffer.concat([Buffer.from([DATA]), chunk])) }
}
async function sendEnd(channel: RTCDataChannel, maxBufferedBytes: number): Promise<void> { await waitForWritable(channel, maxBufferedBytes, 0); channel.send(Buffer.concat([Buffer.from([CONTROL]), Buffer.from(JSON.stringify({ kind: 'end' }))])) }
async function waitForWritable(channel: RTCDataChannel, maxBufferedBytes: number, bytes: number): Promise<void> {
  if (channel.bufferedAmount + bytes <= maxBufferedBytes) return
  channel.bufferedAmountLowThreshold = Math.max(0, maxBufferedBytes - bytes)
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (error?: Error) => { if (settled) return; settled = true; low.unSubscribe(); close.unSubscribe(); error ? reject(error) : resolve() }
    const low = channel.bufferedAmountLow.subscribe(() => { if (channel.bufferedAmount + bytes <= maxBufferedBytes) finish() })
    const close = channel.stateChanged.subscribe((state) => { if (state === 'closed') finish(new DNError('CONNECTION_LOST', 'WebRTC data channel closed')) })
    if (channel.readyState !== 'open') finish(new DNError('CONNECTION_LOST', 'WebRTC data channel closed'))
    else if (channel.bufferedAmount + bytes <= maxBufferedBytes) finish()
  })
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
    throw new DNError('FRAME_INVALID', 'WebRTC SDP does not contain a valid DTLS fingerprint', { cause: error })
  }
}
function canonicalFingerprint(value: string): string {
  const separator = value.indexOf(':')
  if (separator <= 0) throw new DNError('FRAME_INVALID', 'WebRTC DTLS fingerprint is invalid')
  const algorithm = value.slice(0, separator).toLowerCase().replace(/^sha(\d+)$/, 'sha-$1')
  if (algorithm !== 'sha-256' && algorithm !== 'sha-384' && algorithm !== 'sha-512') throw new DNError('FRAME_INVALID', 'WebRTC DTLS fingerprint algorithm is unsupported')
  const digest = value.slice(separator + 1).replace(/:/g, '').toLowerCase()
  const size = algorithm === 'sha-256' ? 64 : algorithm === 'sha-384' ? 96 : 128
  if (!new RegExp(`^[0-9a-f]{${size}}$`).test(digest)) throw new DNError('FRAME_INVALID', 'WebRTC DTLS fingerprint value is invalid')
  return `${algorithm}:${digest}`
}
function matchesCertificateFingerprint(certificate: Buffer, fingerprint: string): boolean {
  const separator = fingerprint.indexOf(':')
  if (separator <= 0) return false
  const algorithm = fingerprint.slice(0, separator).replace('-', '')
  try { return createHash(algorithm).update(certificate).digest('hex') === fingerprint.slice(separator + 1) } catch { return false }
}
function isWebRtcEndpointAddress(value: unknown): value is DNWebRTCEndpointAddress {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (record.signaling === undefined || typeof record.signaling === 'string')
    && (record.peerRef === undefined || (typeof record.peerRef === 'string' && /^[0-9a-f]{64}$/.test(record.peerRef)))
}
function verifyIdentity(id: string, encoded: string): boolean { try { const key = fromBase64(encoded); return key.length === 32 && deriveDeviceId(key) === id } catch { return false } }
function verifySignature(encoded: string, text: string, encodedSignature: string): boolean { try { const key = createPublicKey({ key: Buffer.from([...SPKI_PREFIX, ...fromBase64(encoded)]), format: 'der', type: 'spki' }); return verify(null, Buffer.from(text), key, fromBase64(encodedSignature)) } catch { return false } }
function toBase64(value: Uint8Array): string { return Buffer.from(value).toString('base64url') }
function fromBase64(value: string): Uint8Array { return Uint8Array.from(Buffer.from(value, 'base64url')) }
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> { if (!signal) return promise; if (signal.aborted) return Promise.reject(new DNError('CANCELLED', 'WebRTC operation was cancelled')); return new Promise<T>((resolve, reject) => { const abort = () => { cleanup(); reject(new DNError('CANCELLED', 'WebRTC operation was cancelled')) }; const cleanup = () => signal.removeEventListener('abort', abort); signal.addEventListener('abort', abort, { once: true }); promise.then((value) => { cleanup(); resolve(value) }, (error) => { cleanup(); reject(error) }) }) }
function raceAbortTimeout<T>(promise: Promise<T>, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
  if (timeoutMs === undefined) return raceAbort(promise, signal)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs))
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true })
  return raceAbort(promise, controller.signal).catch((error) => {
    if (controller.signal.aborted && !signal?.aborted) throw new DNError('CONNECT_TIMEOUT', 'WebRTC stream operation timed out', { cause: error })
    throw error
  }).finally(() => clearTimeout(timer))
}
