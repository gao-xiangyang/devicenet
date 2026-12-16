import { createLogger, errorCode } from '../internal/logger.js'
const log = createLogger('utility:upgrade')
import { createPublicKey, randomBytes, verify } from 'node:crypto'
import { Duplex } from 'node:stream'
import type { DNChannelIO, DialOptions, DeviceId, DNDeviceIdentity, DNIdentityKeyHolder, DNConnectionBinding, DNTransportConnection, CloseInfo, DNInboundChannelHandler, Dispose, DNErrorCode } from '../contracts/index.js'
import type * as C from '../contracts/index.js'
import { DNError } from '../errors.js'
import { deriveDeviceId } from '../internal/identity.js'

export type SecureDuplexFactory = (raw: DNChannelIO, direction: 'inbound' | 'outbound', signal?: AbortSignal) => Promise<DNChannelIO>

export type UpgradeOptions = DialOptions & {
  readonly localIdentity: DNDeviceIdentity
  readonly localKey: DNIdentityKeyHolder
  readonly secure: SecureDuplexFactory
} & (
  | { readonly direction: 'outbound'; readonly expectedPeer: DeviceId; readonly binding: DNConnectionBinding }
  | { readonly direction: 'inbound'; readonly accept: (connection: DNTransportConnection) => Promise<void> }
)

export type UpgradeDuplex = (raw: DNChannelIO, options: UpgradeOptions) => Promise<DNTransportConnection>

const MAX_FRAME_BYTES = 64 * 1024
const SPKI_PREFIX = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])

type Control =
  | { readonly kind: 'hello'; readonly id: string; readonly publicKey: string; readonly nonce: string; readonly group: string; readonly usage: C.ConnectionUsage; readonly signature: string }
  | { readonly kind: 'ack'; readonly id: string; readonly publicKey: string; readonly nonce: string; readonly remoteNonce: string; readonly signature: string }
  | { readonly kind: 'confirm'; readonly nonce: string; readonly remoteNonce: string; readonly signature: string }
  | { readonly kind: 'accepted' }
  | { readonly kind: 'rejected'; readonly code: DNErrorCode; readonly message: string }
  | { readonly kind: 'open'; readonly protocol: string }
  | { readonly kind: 'open-ok' }
  | { readonly kind: 'open-reject'; readonly code: DNErrorCode; readonly message: string }

export async function upgradeDuplex(raw: DNChannelIO, options: UpgradeOptions): Promise<DNTransportConnection> {
  log.info('upgrade.start direction=%s', options.direction)
  const socket = await options.secure(raw, options.direction, options.signal)
  const reader = new DNFrameReader(socket)
  try {
    return options.direction === 'outbound'
      ? await establishOutbound(socket, reader, options)
      : await establishInbound(socket, reader, options)
  } catch (error) {
    socket.destroy(error instanceof Error ? error : new Error(String(error)))
    throw error instanceof DNError ? error : new DNError('CONNECTION_FAILED', 'Secure duplex upgrade failed', { cause: error })
  }
}

async function establishOutbound(socket: DNChannelIO, reader: DNFrameReader, options: Extract<UpgradeOptions, { direction: 'outbound' }>): Promise<DNTransportConnection> {
  const nonce = token()
  const binding = options.binding
  const hello = { kind: 'hello' as const, id: options.localIdentity.id, publicKey: encode(options.localIdentity.publicKey), nonce, group: binding.group, usage: binding.usage }
  await writeControl(socket, { ...hello, signature: encode(await options.localKey.sign(Buffer.from(canonical(hello)))) })
  const ack = await reader.readControl<Extract<Control, { kind: 'ack' }>>()
  if (ack.kind !== 'ack' || ack.id !== options.expectedPeer || !validIdentity(ack.id, ack.publicKey) || !verifySignature(ack.publicKey, canonical({ kind: 'ack', id: ack.id, publicKey: ack.publicKey, nonce: ack.nonce, remoteNonce: ack.remoteNonce }), ack.signature) || ack.nonce !== nonce) throw new DNError('IDENTITY_MISMATCH', 'Secure duplex peer identity mismatch')
  const confirm = { kind: 'confirm' as const, nonce: ack.remoteNonce, remoteNonce: nonce }
  await writeControl(socket, { ...confirm, signature: encode(await options.localKey.sign(Buffer.from(canonical(confirm)))) })
  const result = await reader.readControl<Extract<Control, { kind: 'accepted' | 'rejected' }>>()
  if (result.kind !== 'accepted') throw new DNError(result.code, result.message)
  return new DNUpgradedConnection(socket, reader, { id: ack.id, publicKey: decode(ack.publicKey) }, binding, 'outbound')
}

async function establishInbound(socket: DNChannelIO, reader: DNFrameReader, options: Extract<UpgradeOptions, { direction: 'inbound' }>): Promise<DNTransportConnection> {
  const hello = await reader.readControl<Extract<Control, { kind: 'hello' }>>()
  if (hello.kind !== 'hello' || !validIdentity(hello.id, hello.publicKey) || !verifySignature(hello.publicKey, canonical({ kind: 'hello', id: hello.id, publicKey: hello.publicKey, nonce: hello.nonce, group: hello.group, usage: hello.usage }), hello.signature)) throw new DNError('IDENTITY_MISMATCH', 'Secure duplex identity is invalid')
  const binding = { group: hello.group, usage: hello.usage } satisfies DNConnectionBinding
  const remoteNonce = token()
  const ack = { kind: 'ack' as const, id: options.localIdentity.id, publicKey: encode(options.localIdentity.publicKey), nonce: hello.nonce, remoteNonce }
  await writeControl(socket, { ...ack, signature: encode(await options.localKey.sign(Buffer.from(canonical(ack)))) })
  const confirm = await reader.readControl<Extract<Control, { kind: 'confirm' }>>()
  if (confirm.kind !== 'confirm' || confirm.nonce !== remoteNonce || confirm.remoteNonce !== hello.nonce || !verifySignature(hello.publicKey, canonical({ kind: 'confirm', nonce: confirm.nonce, remoteNonce: confirm.remoteNonce }), confirm.signature)) throw new DNError('IDENTITY_MISMATCH', 'Secure duplex confirmation is invalid')
  const connection = new DNUpgradedConnection(socket, reader, { id: hello.id, publicKey: decode(hello.publicKey) }, binding, 'inbound')
  try {
    await options.accept(connection)
    await writeControl(socket, { kind: 'accepted' })
    return connection
  } catch (error) {
    const failure = error instanceof DNError ? error : new DNError('TRUST_DENIED', 'Secure duplex connection rejected', { cause: error })
    await writeControl(socket, { kind: 'rejected', code: failure.code, message: failure.message }).catch(() => {})
    connection.abort(failure)
    throw failure
  }
}

class DNUpgradedConnection implements DNTransportConnection {
  readonly id = `upgrade:${token()}`
  readonly capabilities = { multiplex: false, dedicated: true } as const
  readonly closed: Promise<CloseInfo>
  readonly remoteIdentity: C.DNDeviceIdentity
  readonly binding: C.DNConnectionBinding
  private readonly socket: DNChannelIO
  private readonly reader: DNFrameReader
  private readonly direction: C.Direction
  private resolveClosed!: (reason: CloseInfo) => void
  private handler: DNInboundChannelHandler | undefined
  private used = false
  private closing = false

  constructor(socket: DNChannelIO, reader: DNFrameReader, identity: C.DNDeviceIdentity, binding: C.DNConnectionBinding, direction: C.Direction) {
    this.socket = socket
    this.reader = reader
    this.remoteIdentity = { id: identity.id, publicKey: Uint8Array.from(identity.publicKey) }
    this.binding = { ...binding }
    this.direction = direction
    this.closed = new Promise((resolve) => { this.resolveClosed = resolve })
    socket.once('close', () => this.resolveClosed(this.closing ? { kind: 'normal' } : { kind: 'aborted', error: { code: 'CONNECTION_LOST', message: 'Secure duplex closed' } }))
  }

  async openChannel(protocol: C.ProtocolId): Promise<DNChannelIO> {
    log.debug('channel.open protocol=%j', protocol)
    if (this.direction !== 'outbound' || this.used) throw new DNError('CHANNEL_BUSY', 'Secure duplex dedicated stream is unavailable')
    this.used = true
    await writeControl(this.socket, { kind: 'open', protocol })
    const result = await this.reader.readControl<Extract<Control, { kind: 'open-ok' | 'open-reject' }>>()
    if (result.kind !== 'open-ok') throw new DNError(result.code, result.message)
    return this.byteChannel()
  }

  onChannel(handler: DNInboundChannelHandler): Dispose { this.handler = handler; void this.waitForInboundOpen(); return () => { if (this.handler === handler) this.handler = undefined } }
  async close(): Promise<void> { if (this.closing) return this.closed.then(() => undefined); this.closing = true; this.socket.end(); await onceClose(this.socket); this.resolveClosed({ kind: 'normal' }) }
  abort(error?: Error): void { if (this.closing) return; this.closing = true; this.socket.destroy(error); this.resolveClosed({ kind: 'aborted', error: { code: error instanceof DNError ? error.code : 'CONNECTION_LOST', message: error?.message ?? 'Secure duplex aborted' } }) }

  private async waitForInboundOpen(): Promise<void> {
    if (this.direction !== 'inbound' || this.used) return
    try {
      const request = await this.reader.readControl<Extract<Control, { kind: 'open' }>>()
      if (request.kind !== 'open' || !this.handler) throw new DNError('PROTOCOL_UNSUPPORTED', 'No secure duplex handler is registered')
      let settled = false
      const stream = this.byteChannel()
      await this.handler({ protocol: request.protocol, signal: this.socketSignal(), accept: async () => { if (settled) throw new DNError('CHANNEL_BUSY', 'Stream request was already handled'); settled = true; this.used = true; await writeControl(this.socket, { kind: 'open-ok' }); return stream }, reject: async (error) => { if (settled) return; settled = true; await writeControl(this.socket, { kind: 'open-reject', code: error.code, message: error.message }); this.abort(new Error(error.message)) } })
    } catch (error) { this.abort(error instanceof Error ? error : new Error(String(error))) }
  }

  private byteChannel(): DNChannelIO {
    const reader = this.reader
    const socket = this.socket
    let reading = false
    return new Duplex({
      read() {
        if (reading) return
        reading = true
        void reader.readChunk().then((chunk) => { reading = false; if (chunk === null) this.push(null); else this.push(chunk) }, (error) => { reading = false; this.destroy(error) })
      },
      write(chunk, encoding, callback) { socket.write(typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk, (error) => error ? callback(error) : callback()) },
      final(callback) { socket.end(() => callback()) },
      destroy(error, callback) { if (error) socket.destroy(error); callback(error) },
    })
  }

  private socketSignal(): AbortSignal { const controller = new AbortController(); this.socket.once('close', () => controller.abort()); return controller.signal }
}

class DNFrameReader {
  private buffer = Buffer.alloc(0)
  private ended = false
  private failure: Error | undefined
  private readonly waiters: Array<{ resolve: (value: Buffer | null) => void; reject: (error: Error) => void }> = []
  private readonly socket: DNChannelIO
  constructor(socket: DNChannelIO) {
    this.socket = socket
    socket.on('data', (chunk: Buffer) => this.push(Buffer.from(chunk)))
    socket.once('end', () => this.finish())
    socket.once('error', (error) => this.fail(error))
  }
  async readControl<T extends Control>(): Promise<T> {
    let frame = Buffer.alloc(0)
    for (;;) {
      const chunk = await this.readChunk()
      if (chunk === null) throw new DNError('CONNECTION_LOST', 'Secure duplex ended before a control frame')
      frame = Buffer.concat([frame, chunk])
      const index = frame.indexOf(10)
      if (index >= 0) {
        const rest = frame.subarray(index + 1)
        if (rest.length > 0) this.buffer = Buffer.concat([rest, this.buffer])
        if (index > MAX_FRAME_BYTES) throw new DNError('FRAME_INVALID', 'Upgrade control frame is too large')
        try { return JSON.parse(frame.subarray(0, index).toString('utf8')) as T } catch (error) { throw new DNError('FRAME_INVALID', 'Upgrade control frame is invalid', { cause: error }) }
      }
      if (frame.length > MAX_FRAME_BYTES) throw new DNError('FRAME_INVALID', 'Upgrade control frame is too large')
    }
  }
  readChunk(): Promise<Buffer | null> {
    if (this.buffer.length > 0) { const chunk = this.buffer; this.buffer = Buffer.alloc(0); return Promise.resolve(chunk) }
    if (this.failure) return Promise.reject(this.failure)
    if (this.ended) return Promise.resolve(null)
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }))
  }
  private push(chunk: Buffer): void { if (this.waiters.length > 0) this.waiters.shift()!.resolve(chunk); else this.buffer = Buffer.concat([this.buffer, chunk]) }
  private finish(): void { this.ended = true; for (const waiter of this.waiters.splice(0)) waiter.resolve(null) }
  private fail(error: Error): void { this.failure = error; for (const waiter of this.waiters.splice(0)) waiter.reject(error) }
}

function writeControl(socket: DNChannelIO, value: Control): Promise<void> { const frame = Buffer.from(`${JSON.stringify(value)}\n`, 'utf8'); if (frame.length > MAX_FRAME_BYTES) return Promise.reject(new DNError('RESOURCE_LIMIT', 'Upgrade control frame is too large')); return new Promise((resolve, reject) => socket.write(frame, (error) => error ? reject(error) : resolve())) }
function canonical(value: object): string { return JSON.stringify(value, Object.keys(value).sort()) }
function validIdentity(id: string, encoded: string): boolean { try { const key = decode(encoded); return /^[0-9a-f]{64}$/.test(id) && key.length === 32 && deriveDeviceId(key) === id } catch { return false } }
function verifySignature(encoded: string, data: string, signature: string): boolean { try { const key = createPublicKey({ key: Buffer.from([...SPKI_PREFIX, ...decode(encoded)]), format: 'der', type: 'spki' }); return verify(null, Buffer.from(data), key, decode(signature)) } catch { return false } }
function encode(value: Uint8Array): string { return Buffer.from(value).toString('base64url') }
function decode(value: string): Uint8Array { return Uint8Array.from(Buffer.from(value, 'base64url')) }
function token(): string { return randomBytes(18).toString('base64url') }
function onceClose(socket: DNChannelIO): Promise<void> { return socket.destroyed ? Promise.resolve() : new Promise((resolve) => socket.once('close', () => resolve())) }
