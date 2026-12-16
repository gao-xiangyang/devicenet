import { createLogger, errorCode } from '../../../internal/logger.js'
const log = createLogger('transport:tcp')
import { createPublicKey, verify, randomBytes, type KeyObject } from 'node:crypto'
import { Duplex } from 'node:stream'
import type * as C from '../../../contracts/index.js'
import { DNError } from '../../../errors.js'
import { deriveDeviceId } from '../../../internal/identity.js'
import { consumeNativeKey } from '../../../internal/native-identity.js'
import { createLibp2p, type Libp2p } from 'libp2p'
import { tcp } from '@libp2p/tcp'
import { noise } from '@libp2p/noise'
import { yamux } from '@libp2p/yamux'
import { identify } from '@libp2p/identify'
import { keys as libp2pKeys } from '@libp2p/crypto'
import { multiaddr, type Multiaddr } from '@multiformats/multiaddr'
import type { Connection, Stream } from '@libp2p/interface'
import type { Transport } from '@libp2p/interface'
import type { Uint8ArrayList } from 'uint8arraylist'
import type { PrivateKey } from '@libp2p/interface'

type Libp2pTransportFactory = NonNullable<NonNullable<Parameters<typeof createLibp2p>[0]>['transports']>[number]

export interface DNTcpAddress { readonly host: string; readonly port: number }
export interface DNTcpProviderOptions {
  readonly name: string
  readonly type: C.TransportType
  readonly listen?: { readonly host: string; readonly port: number }
  readonly advertiseHosts: readonly string[]
  readonly capabilities: C.DNTransportCapabilities
  readonly maxPending: number
  readonly dialTimeoutMs: number
  readonly closeTimeoutMs: number
  allowDial(address: DNTcpAddress): boolean
  readonly transportFactories?: Array<Libp2pTransportFactory>
  readonly listenAddresses?: readonly Multiaddr[]
  readonly publishMultiaddrEndpoints?: boolean
  readonly multiaddrEndpointType?: C.TransportType
  readonly endpointToMultiaddr?: (address: unknown) => ReturnType<typeof multiaddr>
  readonly allowEndpoint?: (address: unknown) => boolean
  readonly connectionPath?: C.DNConnectionPathInfo
}

const HANDSHAKE_PROTOCOL = '/dsh-device-network/tcp-handshake/1.0.0'
const BUSINESS_PROTOCOL = '/dsh-device-network/tcp-stream/1.0.0'
const SPKI_PREFIX = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])

type Hello = { readonly type: 'hello'; readonly id: string; readonly publicKey: string; readonly nonce: string; readonly group: string; readonly usage: C.ConnectionUsage }
type Ack = { readonly type: 'ack'; readonly id: string; readonly publicKey: string; readonly nonce: string; readonly signature: string }
type Result = { readonly type: 'accepted' } | { readonly type: 'rejected'; readonly code: C.DNErrorCode; readonly message: string }
type Open = { readonly type: 'open'; readonly protocol: string }

export class DNTcpTransportProvider implements C.DNTransportProvider {
  readonly name: string
  readonly type: C.TransportType
  readonly capabilities: C.DNTransportCapabilities
  private readonly options: DNTcpProviderOptions
  private node: Libp2p | undefined
  private context: C.DNTransportContext | undefined
  private endpointDisposers: C.Dispose[] = []
  private multiaddrDispose: C.Dispose | undefined
  private multiaddrListener: (() => void) | undefined
  private readonly connections = new Map<string, DNTcpConnection>()

  constructor(options: DNTcpProviderOptions) {
    this.options = options
    this.name = options.name
    this.type = options.type
    this.capabilities = options.capabilities
  }

  canDial(endpoint: C.DNDeviceEndpoint): boolean {
    if (endpoint.transport !== this.type) return false
    if (this.options.allowEndpoint) return this.options.allowEndpoint(endpoint.address)
    return isTcpAddress(endpoint.address) && this.options.allowDial(endpoint.address)
  }

  async start(context: C.DNTransportContext): Promise<void> {
    log.info('provider.start name=%j', this.name)
    if (this.node) return
    this.context = context
    const listen = [
      ...(this.options.listen ? [`/ip4/${this.options.listen.host}/tcp/${this.options.listen.port}`] : []),
      ...(this.options.listenAddresses?.map((address) => address.toString()) ?? []),
    ]
    const privateKey = consumeNativeKey(context.localKey, (value) => adaptLibp2pPrivateKey(value))
    if (!privateKey) throw new DNError('PROVIDER_FAILED', 'TCP provider requires an Ed25519 identity key adapter')
    this.node = await createLibp2p({
      privateKey,
      addresses: { listen },
      transports: this.options.transportFactories ?? [tcp()],
      connectionEncrypters: [noise()],
      streamMuxers: [yamux()],
      services: { identify: identify() },
      connectionManager: { maxConnections: this.options.maxPending },
    })
    await this.node.handle(HANDSHAKE_PROTOCOL, (stream, connection) => { void this.handleHandshake(stream, connection) }, { runOnLimitedConnection: true })
    await this.node.handle(BUSINESS_PROTOCOL, (stream, connection) => { void this.handleBusiness(stream, connection) }, { runOnLimitedConnection: true })
    await this.node.start()
    if (this.options.listen) {
      const port = actualPort(this.node, this.options.listen.port)
      this.endpointDisposers.push(context.publishEndpoints(this.options.advertiseHosts.map((host) => ({ transport: this.type, address: { host, port } }))))
    }
    if (this.options.publishMultiaddrEndpoints) {
      const refresh = () => {
        const endpoints = this.node?.getMultiaddrs().map((address) => ({ transport: this.options.multiaddrEndpointType ?? this.type, address: address.toString() })) ?? []
        void this.multiaddrDispose?.()
        this.multiaddrDispose = endpoints.length > 0 ? context.publishEndpoints(endpoints) : undefined
      }
      this.multiaddrListener = refresh
      this.node.addEventListener('self:peer:update', refresh)
      this.node.addEventListener('transport:listening', refresh)
      refresh()
    }
  }

  async dial(endpoint: C.DNDeviceEndpoint, options: C.DNTransportDialContext): Promise<C.DNTransportConnection> {
    log.info('dial.start name=%j peer=%s', this.name, options.expectedPeer)
    const node = this.node
    if (!node) throw new DNError('PROVIDER_UNAVAILABLE', 'TCP provider is not started')
    if (!this.canDial(endpoint)) throw new DNError('ENDPOINT_INVALID', 'TCP endpoint is invalid')
    const controller = new AbortController()
    const signal = options.signal
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), Math.min(options.timeoutMs ?? this.options.dialTimeoutMs, this.options.dialTimeoutMs))
    let connection: Connection | undefined
    try {
      const address = endpoint.address as DNTcpAddress
      const target = this.options.endpointToMultiaddr?.(endpoint.address) ?? multiaddr(`/ip4/${address.host}/tcp/${address.port}`)
      connection = await node.dial(target, { signal: controller.signal, force: true })
      const identity = await this.outboundHandshake(connection, { ...options, signal: controller.signal })
      return this.wrap(connection, identity, options.binding)
    } catch (error) {
      connection?.abort(error instanceof Error ? error : new Error(String(error)))
      if (signal?.aborted) throw new DNError('CANCELLED', 'TCP dial was cancelled', { cause: error })
      if (controller.signal.aborted) throw new DNError('CONNECT_TIMEOUT', 'TCP dial timed out', { cause: error })
      throw error instanceof DNError ? error : new DNError('CONNECTION_FAILED', 'TCP dial failed', { cause: error })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async stop(): Promise<void> {
    log.info('provider.stop name=%j', this.name)
    await Promise.all(this.endpointDisposers.map((dispose) => dispose()))
    this.endpointDisposers = []
    if (this.node && this.multiaddrListener) {
      this.node.removeEventListener('self:peer:update', this.multiaddrListener)
      this.node.removeEventListener('transport:listening', this.multiaddrListener)
    }
    this.multiaddrListener = undefined
    await this.multiaddrDispose?.()
    this.multiaddrDispose = undefined
    await Promise.all([...this.connections.values()].map((connection) => connection.close()))
    this.connections.clear()
    const node = this.node
    this.node = undefined
    this.context = undefined
    if (node) await node.stop()
  }

  private async outboundHandshake(connection: Connection, options: C.DNTransportDialContext): Promise<C.DNDeviceIdentity> {
    log.debug('handshake.outbound peer=%s', options.expectedPeer)
    const stream = await connection.newStream(HANDSHAKE_PROTOCOL, { signal: options.signal, runOnLimitedConnection: true })
    const nonce = randomBytes(18).toString('base64url')
    const hello: Hello = { type: 'hello', id: options.localIdentity.id, publicKey: toBase64(options.localIdentity.publicKey), nonce, group: options.binding.group, usage: options.binding.usage }
    await sendLine(stream, hello)
    const ack = await readLine<Ack>(stream)
    if (ack.type !== 'ack' || !validIdentity(ack.id, ack.publicKey) || ack.id !== options.expectedPeer || !matchesNoisePeer(connection, ack.publicKey) || !verifySignature(ack.publicKey, handshakeText(nonce, ack.nonce, options.binding), ack.signature)) {
      stream.abort(new Error('TCP peer identity mismatch'))
      throw new DNError('IDENTITY_MISMATCH', 'TCP peer identity mismatch')
    }
    const localKey = this.context?.localKey
    if (!localKey) throw new DNError('PROVIDER_UNAVAILABLE', 'TCP provider has no local key')
    const signature = await localKey.sign(Buffer.from(handshakeText(ack.nonce, nonce, options.binding)))
    await sendLine(stream, { type: 'confirm', signature: toBase64(signature) })
    const result = await readLine<Result>(stream)
    await stream.close().catch(() => {})
    if (result.type !== 'accepted') throw new DNError(result.code, result.message)
    return { id: ack.id, publicKey: fromBase64(ack.publicKey) }
  }

  private async handleHandshake(stream: Stream, connection: Connection): Promise<void> {
    log.debug('handshake.inbound')
    try {
      const hello = await readLine<Hello>(stream)
      if (hello.type !== 'hello' || !validBinding(hello) || !validIdentity(hello.id, hello.publicKey) || !matchesNoisePeer(connection, hello.publicKey)) throw new DNError('IDENTITY_MISMATCH', 'Invalid TCP handshake identity')
      const context = this.context
      if (!context) throw new DNError('PROVIDER_UNAVAILABLE', 'TCP provider is not started')
      const nonce = randomBytes(18).toString('base64url')
      const signature = await context.localKey.sign(Buffer.from(handshakeText(hello.nonce, nonce, { group: hello.group, usage: hello.usage })))
      await sendLine(stream, { type: 'ack', id: context.localIdentity.id, publicKey: toBase64(context.localIdentity.publicKey), nonce, signature: toBase64(signature) } satisfies Ack)
      const confirm = await readLine<{ readonly type: 'confirm'; readonly signature: string }>(stream)
      if (confirm.type !== 'confirm' || !verifySignature(hello.publicKey, handshakeText(nonce, hello.nonce, { group: hello.group, usage: hello.usage }), confirm.signature)) throw new DNError('IDENTITY_MISMATCH', 'Invalid TCP handshake signature')
      const wrapped = this.wrap(connection, { id: hello.id, publicKey: fromBase64(hello.publicKey) }, { group: hello.group, usage: hello.usage })
      try {
        await context.accept(wrapped)
        await sendLine(stream, { type: 'accepted' } satisfies Result)
      } catch (error) {
        const failure = error instanceof DNError ? error : new DNError('TRUST_DENIED', 'TCP connection rejected', { cause: error })
        await sendLine(stream, { type: 'rejected', code: failure.code, message: failure.message } satisfies Result)
        await stream.close().catch(() => {})
        setTimeout(() => wrapped.abort(failure), 100)
        return
      }
      await stream.close().catch(() => {})
    } catch (error) {
      const failure = error instanceof DNError
        ? error
        : new DNError('CONNECTION_FAILED', 'TCP handshake failed', { cause: error })
      await sendLine(stream, { type: 'rejected', code: failure.code, message: failure.message } satisfies Result).catch(() => {})
      stream.abort(failure)
      connection.abort(failure)
    }
  }

  private async handleBusiness(stream: Stream, connection: Connection): Promise<void> {
    log.debug('channel.inbound')
    const wrapped = [...this.connections.values()].find((candidate) => candidate.connection.id === connection.id)
    if (!wrapped) { stream.abort(new Error('Unknown TCP connection')); return }
    try {
      const open = await readLine<Open>(stream)
      if (open.type !== 'open') throw new DNError('FRAME_INVALID', 'Invalid TCP stream request')
      const requestController = new AbortController()
      const cancelRequest = () => requestController.abort()
      stream.addEventListener('close', cancelRequest, { once: true })
      stream.addEventListener('end', cancelRequest, { once: true })
      connection.addEventListener('close', cancelRequest, { once: true })
      await wrapped.emit({ protocol: open.protocol, signal: requestController.signal, accept: async () => { await sendLine(stream, { type: 'accepted' } satisfies Result); return adaptStream(stream) }, reject: async (error) => { await sendLine(stream, { type: 'rejected', code: error.code, message: error.message } satisfies Result); stream.abort(new Error(error.message)) } })
    } catch (error) { stream.abort(error instanceof Error ? error : new Error(String(error))) }
  }

  private wrap(connection: Connection, identity: C.DNDeviceIdentity, binding: C.DNConnectionBinding): DNTcpConnection {
    const wrapped = new DNTcpConnection(connection, identity, binding, this.capabilities, this.options.connectionPath ?? { kind: 'direct', mechanism: 'tcp' })
    this.connections.set(wrapped.id, wrapped)
    void wrapped.closed.then(() => this.connections.delete(wrapped.id))
    return wrapped
  }
}

class DNTcpConnection implements C.DNTransportConnection {
  readonly id: string
  readonly remoteIdentity: C.DNDeviceIdentity
  readonly binding: C.DNConnectionBinding
  readonly capabilities: C.DNTransportCapabilities
  readonly path: C.DNConnectionPathInfo | undefined
  readonly closed: Promise<C.CloseInfo>
  private resolveClosed!: (reason: C.CloseInfo) => void
  private handler: C.DNInboundChannelHandler | undefined
  readonly connection: Connection
  constructor(connection: Connection, identity: C.DNDeviceIdentity, binding: C.DNConnectionBinding, capabilities: C.DNTransportCapabilities, path?: C.DNConnectionPathInfo) {
    this.connection = connection
    this.id = `tcp:${connection.id}`
    this.remoteIdentity = { id: identity.id, publicKey: Uint8Array.from(identity.publicKey) }
    this.binding = { ...binding }
    this.capabilities = capabilities
    this.path = path === undefined ? undefined : { ...path }
    this.closed = new Promise((resolve) => { this.resolveClosed = resolve })
    connection.addEventListener('close', () => this.resolveClosed({ kind: 'aborted', error: { code: 'CONNECTION_LOST', message: 'TCP connection closed' } }), { once: true })
  }
  async openChannel(protocol: C.ProtocolId, options: C.DialOptions = {}): Promise<C.DNChannelIO> {
    log.debug('channel.open protocol=%j', protocol)
    const stream = await this.connection.newStream(BUSINESS_PROTOCOL, { runOnLimitedConnection: true, signal: options.signal })
    try {
      await withStreamTimeout(sendLine(stream, { type: 'open', protocol } satisfies Open), stream, options)
      const result = await withStreamTimeout(readLine<Result>(stream), stream, options)
      if (result.type !== 'accepted') throw new DNError(result.code, result.message)
      return adaptStream(stream)
    } catch (error) {
      stream.abort(error instanceof Error ? error : new Error(String(error)))
      throw error instanceof DNError ? error : new DNError('CONNECTION_FAILED', 'TCP stream opening failed', { cause: error })
    }
  }
  onChannel(handler: C.DNInboundChannelHandler): C.Dispose { this.handler = handler; return () => { this.handler = undefined } }
  async close(): Promise<void> { await this.connection.close(); this.resolveClosed({ kind: 'normal' }) }
  abort(error?: Error): void { this.connection.abort(error ?? new Error('TCP connection aborted')); this.resolveClosed({ kind: 'aborted', error: { code: 'CONNECTION_LOST', message: error?.message ?? 'TCP connection aborted' } }) }
  async emit(request: C.DNInboundChannel): Promise<void> {
    const handler = this.handler
    if (handler) {
      await handler(request)
      return
    }
    await request.reject({ code: 'PROTOCOL_UNSUPPORTED', message: 'TCP connection has no stream handler' })
  }
}

function adaptStream(stream: Stream): C.DNChannelIO {
  let reading = false
  let ended = false
  const state = streamState(stream)
  return new Duplex({
    read() {
      if (reading || ended) return
      reading = true
      void (async () => {
        try {
          if (state.buffer.byteLength > 0) {
            const chunk = state.buffer
            state.buffer = new Uint8Array(0)
            this.push(chunk)
            return
          }
          const result = await state.iterator.next()
          if (result.done) {
            ended = true
            this.push(null)
          } else {
            this.push(asBytes(result.value))
          }
        } catch (error) {
          ended = true
          this.destroy(error instanceof Error ? error : new Error(String(error)))
        } finally {
          reading = false
        }
      })()
    },
    write(chunk, _encoding, callback) { try { if (stream.send(Uint8Array.from(chunk as Uint8Array))) callback(); else void stream.onDrain().then(() => callback(), callback) } catch (error) { callback(error instanceof Error ? error : new Error(String(error))) } },
    final(callback) { void stream.close().then(() => callback(), callback) },
    destroy(error, callback) { if (error) stream.abort(error); callback(error) },
  }) as C.DNChannelIO
}

function asBytes(value: Uint8Array | Uint8ArrayList): Uint8Array { return value instanceof Uint8Array ? value : value.subarray() }
const MAX_CONTROL_FRAME_BYTES = 64 * 1024
type StreamState = { readonly iterator: AsyncIterator<Uint8Array | Uint8ArrayList>; buffer: Uint8Array }
const streamStates = new WeakMap<object, StreamState>()
function streamState(stream: AsyncIterable<Uint8Array | Uint8ArrayList>): StreamState {
  const key = stream as object
  const existing = streamStates.get(key)
  if (existing) return existing
  const state: StreamState = { iterator: stream[Symbol.asyncIterator](), buffer: new Uint8Array(0) }
  streamStates.set(key, state)
  return state
}
async function withStreamTimeout<T>(promise: Promise<T>, stream: Stream, options: C.DialOptions): Promise<T> {
  if (options.timeoutMs === undefined && !options.signal) return promise
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  let abandoned = false
  const cancellation = new Promise<T>((_, reject) => {
    if (options.signal) {
      abort = () => { abandoned = true; reject(new DNError('CANCELLED', 'TCP stream operation was cancelled')) }
      if (options.signal.aborted) abort()
      else options.signal.addEventListener('abort', abort, { once: true })
    }
    if (options.timeoutMs !== undefined) timer = setTimeout(() => { abandoned = true; reject(new DNError('CONNECT_TIMEOUT', 'TCP stream operation timed out')) }, Math.max(1, options.timeoutMs))
  })
  try { return await Promise.race([promise, cancellation]) }
  finally {
    if (timer) clearTimeout(timer)
    if (abort && options.signal) options.signal.removeEventListener('abort', abort)
    void promise.catch(() => {})
    if (abandoned) stream.abort(new Error('TCP stream operation cancelled or timed out'))
  }
}
async function sendLine(stream: Stream, value: unknown): Promise<void> {
  const frame = Uint8Array.from(Buffer.from(`${JSON.stringify(value)}\n`, 'utf8'))
  if (frame.byteLength > MAX_CONTROL_FRAME_BYTES) throw new DNError('RESOURCE_LIMIT', 'TCP control frame is too large')
  stream.send(frame)
  await stream.onDrain()
}
async function readLine<T>(stream: AsyncIterable<Uint8Array | Uint8ArrayList>): Promise<T> {
  const state = streamState(stream)
  for (;;) {
    const index = state.buffer.indexOf(10)
    if (index >= 0) {
      if (index > MAX_CONTROL_FRAME_BYTES) throw new DNError('FRAME_INVALID', 'TCP control frame is too large')
      const line = Buffer.from(state.buffer.subarray(0, index)).toString('utf8')
      state.buffer = state.buffer.subarray(index + 1)
      try { return JSON.parse(line) as T } catch (error) { throw new DNError('FRAME_INVALID', 'TCP control frame is invalid', { cause: error }) }
    }
    const result = await state.iterator.next()
    if (result.done) throw new DNError('CONNECTION_LOST', 'TCP stream ended before a message')
    const chunk = asBytes(result.value)
    const combined = new Uint8Array(state.buffer.byteLength + chunk.byteLength)
    combined.set(state.buffer)
    combined.set(chunk, state.buffer.byteLength)
    state.buffer = combined
    if (state.buffer.indexOf(10) < 0 && state.buffer.byteLength > MAX_CONTROL_FRAME_BYTES) throw new DNError('FRAME_INVALID', 'TCP control frame is too large')
  }
}
function isTcpAddress(value: unknown): value is DNTcpAddress { return !!value && typeof value === 'object' && typeof (value as DNTcpAddress).host === 'string' && Number.isInteger((value as DNTcpAddress).port) && (value as DNTcpAddress).port > 0 && (value as DNTcpAddress).port <= 65535 }
function validBinding(value: Hello): boolean { return value.group.length > 0 && value.group.length <= 64 && (value.usage === 'shared' || value.usage === 'dedicated') }
function validIdentity(id: string, encoded: string): boolean { try { const key = fromBase64(encoded); return /^[0-9a-f]{64}$/.test(id) && key.length === 32 && deriveDeviceId(key) === id } catch { return false } }
function handshakeText(first: string, second: string, binding: C.DNConnectionBinding): string { return `dsh-device-network|${first}|${second}|${binding.group}|${binding.usage}` }
function verifySignature(encodedPublicKey: string, message: string, encodedSignature: string): boolean { try { const raw = fromBase64(encodedPublicKey); const key = createPublicKey({ key: Buffer.from([...SPKI_PREFIX, ...raw]), type: 'spki', format: 'der' }); return verify(null, Buffer.from(message), key, Buffer.from(fromBase64(encodedSignature))) } catch { return false } }
function toBase64(value: Uint8Array): string { return Buffer.from(value).toString('base64url') }
function fromBase64(value: string): Uint8Array { return Uint8Array.from(Buffer.from(value, 'base64url')) }
function actualPort(node: Libp2p, requested: number): number { if (requested > 0) return requested; const address = node.getMultiaddrs().find((item) => item.toString().includes('/tcp/')); return Number(address?.getComponents().find((component) => component.name === 'tcp')?.value ?? 0) }
function matchesNoisePeer(connection: Connection, encodedPublicKey: string): boolean {
  try {
    const expected = fromBase64(encodedPublicKey)
    const actual = connection.remotePeer.publicKey?.raw
    return !!actual && actual.length === expected.length && actual.every((value, index) => value === expected[index])
  } catch { return false }
}

function adaptLibp2pPrivateKey(value: unknown): PrivateKey {
  if (!isNodeEd25519Key(value)) throw new DNError('PROVIDER_FAILED', 'TCP provider received an invalid identity key')
  const jwk = value.export({ format: 'jwk' }) as { d?: string; x?: string }
  if (typeof jwk.d !== 'string' || typeof jwk.x !== 'string') throw new DNError('PROVIDER_FAILED', 'TCP provider identity key cannot be exported')
  return libp2pKeys.privateKeyFromRaw(Buffer.concat([Buffer.from(jwk.d, 'base64url'), Buffer.from(jwk.x, 'base64url')]))
}

function isNodeEd25519Key(value: unknown): value is KeyObject {
  return !!value && typeof value === 'object' && 'asymmetricKeyType' in value && (value as KeyObject).asymmetricKeyType === 'ed25519'
}
