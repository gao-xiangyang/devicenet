import { createLogger, errorCode } from '../../internal/logger.js'
const log = createLogger('signaling:manual')
import { createPublicKey, verify } from 'node:crypto'
import type { DeviceId, DNDeviceIdentity, Dispose, DNIdentityKeyHolder } from '../../contracts/index.js'
import { DNError } from '../../errors.js'
import { deriveDeviceId } from '../../internal/identity.js'

export type DNSignalingMessageType = 'offer' | 'answer' | 'cancel'
export type DNSignalingJson = null | boolean | number | string | readonly DNSignalingJson[] | { readonly [key: string]: DNSignalingJson }

export interface DNSignalingMessage {
  readonly version: 1
  readonly negotiationId: string
  readonly from: DeviceId
  readonly to: DeviceId
  readonly type: DNSignalingMessageType
  readonly payload: DNSignalingJson
  readonly expiresAt: number
  readonly publicKey: string
  readonly signature: string
}

export interface DNSignalingMessageInput {
  readonly version?: 1
  readonly negotiationId: string
  readonly from?: DeviceId
  readonly to: DeviceId
  readonly type: DNSignalingMessageType
  readonly payload: DNSignalingJson
  readonly expiresAt: number
}

export interface DNSignalingExchange {
  send(message: DNSignalingMessageInput, signal?: AbortSignal): Promise<void>
  subscribe(handler: (message: DNSignalingMessage) => void | Promise<void>): Dispose
  /** Core-owned identity material is bound when the Transport starts. */
  configure?(localIdentity: DNDeviceIdentity, localKey: DNIdentityKeyHolder): void
}

export interface DNManualSignalingExchangeOptions {
  readonly localIdentity?: DNDeviceIdentity
  readonly localKey?: DNIdentityKeyHolder
  readonly maxMessageBytes?: number
  readonly now?: () => number
}

const DEFAULT_MAX_MESSAGE_BYTES = 64 * 1024
const MAX_SIGNALING_LIFETIME_MS = 24 * 60 * 60 * 1000

export class DNManualSignalingExchange implements DNSignalingExchange {
  private localIdentity: DNDeviceIdentity | undefined
  private localKey: DNIdentityKeyHolder | undefined
  private readonly maxMessageBytes: number
  private readonly now: () => number
  private readonly handlers = new Set<(message: DNSignalingMessage) => void | Promise<void>>()
  private readonly outgoing = new Set<(text: string) => void>()
  private readonly seen = new Map<string, number>()

  constructor(options: DNManualSignalingExchangeOptions = {}) {
    if (options.maxMessageBytes !== undefined && (!Number.isInteger(options.maxMessageBytes) || options.maxMessageBytes < 1024)) throw new TypeError('maxMessageBytes must be at least 1024')
    if ((options.localIdentity === undefined) !== (options.localKey === undefined)) throw new TypeError('localIdentity and localKey must be provided together')
    this.localIdentity = options.localIdentity === undefined ? undefined : { id: options.localIdentity.id, publicKey: Uint8Array.from(options.localIdentity.publicKey) }
    this.localKey = options.localKey
    this.maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES
    this.now = options.now ?? Date.now
  }

  configure(localIdentity: DNDeviceIdentity, localKey: DNIdentityKeyHolder): void {
    if (this.localIdentity && this.localIdentity.id !== localIdentity.id) throw new DNError('IDENTITY_MISMATCH', 'Manual signaling identity cannot change')
    if (this.localIdentity && !sameBytes(this.localIdentity.publicKey, localIdentity.publicKey)) throw new DNError('IDENTITY_MISMATCH', 'Manual signaling public key cannot change')
    this.localIdentity ??= { id: localIdentity.id, publicKey: Uint8Array.from(localIdentity.publicKey) }
    this.localKey ??= localKey
  }

  async send(input: DNSignalingMessageInput, signal?: AbortSignal): Promise<void> {
    log.debug('signal.send type=%s negotiation=%j', input.type, input.negotiationId)
    if (signal?.aborted) throw new DNError('CANCELLED', 'Signaling send was cancelled')
    if (this.outgoing.size === 0) throw new DNError('PROVIDER_UNAVAILABLE', 'Manual signaling has no outgoing receiver')
    if (input.expiresAt > this.now() + MAX_SIGNALING_LIFETIME_MS) throw new DNError('FRAME_INVALID', 'Signaling message expiry is too far in the future')
    const message = await this.sign(input)
    const text = JSON.stringify(message)
    this.assertSize(text)
    for (const listener of [...this.outgoing]) {
      if (signal?.aborted) throw new DNError('CANCELLED', 'Signaling send was cancelled')
      try { listener(text) } catch { log.error('signal.listener.failed') }
    }
  }

  onOutgoing(listener: (text: string) => void): Dispose {
    this.outgoing.add(listener)
    return () => { this.outgoing.delete(listener) }
  }

  subscribe(handler: (message: DNSignalingMessage) => void | Promise<void>): Dispose {
    this.handlers.add(handler)
    return () => { this.handlers.delete(handler) }
  }

  async importMessage(text: string, signal?: AbortSignal): Promise<void> {
    log.debug('signal.import bytes=%d', Buffer.byteLength(text))
    if (signal?.aborted) throw new DNError('CANCELLED', 'Signaling import was cancelled')
    this.assertSize(text)
    let value: unknown
    try { value = JSON.parse(text) } catch (error) { throw new DNError('FRAME_INVALID', 'Signaling message is not valid JSON', { cause: error }) }
    const message = this.validate(value)
    const localIdentity = this.requireIdentity()
    if (message.to !== localIdentity.id) throw new DNError('BINDING_REJECTED', 'Signaling message target does not match this device')
    const now = this.now()
    if (message.expiresAt <= now) throw new DNError('CONNECT_TIMEOUT', 'Signaling message has expired')
    if (message.expiresAt > now + MAX_SIGNALING_LIFETIME_MS) throw new DNError('FRAME_INVALID', 'Signaling message expiry is too far in the future')
    // The wire signature may have more than one accepted base64 spelling.
    // Replay tracking must use the verified bytes, otherwise a re-encoded
    // copy of the same signed message bypasses the cache.
    const replayKey = `${message.from}:${message.negotiationId}:${message.type}:${encode(decode(message.signature))}`
    this.pruneSeen()
    if (this.seen.has(replayKey)) throw new DNError('BINDING_REJECTED', 'Signaling message was already imported')
    this.seen.set(replayKey, message.expiresAt)
    for (const handler of [...this.handlers]) {
      if (signal?.aborted) throw new DNError('CANCELLED', 'Signaling import was cancelled')
      await handler(message)
    }
  }

  private async sign(input: DNSignalingMessageInput): Promise<DNSignalingMessage> {
    if (input.version !== undefined && input.version !== 1) throw new DNError('FRAME_INVALID', 'Unsupported signaling version')
    const localIdentity = this.requireIdentity()
    const localKey = this.requireKey()
    const unsigned = validateUnsigned({ ...input, from: localIdentity.id })
    const publicKey = encode(localIdentity.publicKey)
    const signature = encode(await localKey.sign(Buffer.from(canonical({ ...unsigned, publicKey }), 'utf8')))
    return { ...unsigned, publicKey, signature }
  }

  private requireIdentity(): DNDeviceIdentity {
    if (!this.localIdentity) throw new DNError('NOT_READY', 'Manual signaling identity is not configured')
    return this.localIdentity
  }

  private requireKey(): DNIdentityKeyHolder {
    if (!this.localKey) throw new DNError('NOT_READY', 'Manual signaling signer is not configured')
    return this.localKey
  }

  private validate(value: unknown): DNSignalingMessage {
    if (!value || typeof value !== 'object') throw new DNError('FRAME_INVALID', 'Signaling message must be an object')
    const record = value as Record<string, unknown>
    const unsigned = validateUnsigned(record)
    if (typeof record.publicKey !== 'string' || typeof record.signature !== 'string') throw new DNError('FRAME_INVALID', 'Signaling identity proof is missing')
    const publicKey = decode(record.publicKey)
    if (publicKey.length !== 32 || deriveDeviceId(publicKey) !== unsigned.from) throw new DNError('IDENTITY_MISMATCH', 'Signaling identity does not match its public key')
    const signature = decode(record.signature)
    if (signature.length !== 64) throw new DNError('IDENTITY_MISMATCH', 'Signaling signature is invalid')
    const expected = canonical({ ...unsigned, publicKey: record.publicKey })
    if (!verifyEd25519(publicKey, Buffer.from(expected, 'utf8'), signature)) throw new DNError('IDENTITY_MISMATCH', 'Signaling signature verification failed')
    return { ...unsigned, publicKey: record.publicKey, signature: record.signature }
  }

  private assertSize(text: string): void {
    if (Buffer.byteLength(text, 'utf8') > this.maxMessageBytes) throw new DNError('RESOURCE_LIMIT', 'Signaling message is too large')
  }

  private pruneSeen(): void {
    const now = this.now()
    for (const [key, expiresAt] of this.seen) if (expiresAt <= now) this.seen.delete(key)
  }
}

function validateUnsigned(value: Record<string, unknown>): Omit<DNSignalingMessage, 'publicKey' | 'signature'> {
  if (value.version !== undefined && value.version !== 1) throw new DNError('FRAME_INVALID', 'Unsupported signaling version')
  if (typeof value.negotiationId !== 'string' || value.negotiationId.length === 0 || value.negotiationId.length > 128) throw new DNError('FRAME_INVALID', 'Invalid signaling negotiation id')
  if (typeof value.from !== 'string' || !/^[0-9a-f]{64}$/.test(value.from)) throw new DNError('FRAME_INVALID', 'Invalid signaling sender')
  if (typeof value.to !== 'string' || !/^[0-9a-f]{64}$/.test(value.to)) throw new DNError('FRAME_INVALID', 'Invalid signaling recipient')
  if (value.type !== 'offer' && value.type !== 'answer' && value.type !== 'cancel') throw new DNError('FRAME_INVALID', 'Invalid signaling message type')
  if (!isJsonValue(value.payload)) throw new DNError('FRAME_INVALID', 'Signaling payload must be JSON data')
  if (typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= 0) throw new DNError('FRAME_INVALID', 'Invalid signaling expiry')
  return { version: 1, negotiationId: value.negotiationId, from: value.from, to: value.to, type: value.type, payload: value.payload, expiresAt: value.expiresAt }
}

function isJsonValue(value: unknown): value is DNSignalingJson {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJsonValue)
  if (typeof value !== 'object') return false
  return Object.values(value).every(isJsonValue)
}

function canonical(value: object): string {
  const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalValue(item)}`)
  return `{${entries.join(',')}}`
}

function canonicalValue(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(',')}]`
  return canonical(value as object)
}

function verifyEd25519(publicKey: Uint8Array, data: Uint8Array, signature: Uint8Array): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from([...SPKI_PREFIX, ...publicKey]), format: 'der', type: 'spki' })
    return verify(null, data, key, signature)
  } catch { return false }
}

function encode(value: Uint8Array): string { return Buffer.from(value).toString('base64url') }
function decode(value: string): Uint8Array { return Uint8Array.from(Buffer.from(value, 'base64url')) }
function sameBytes(a: Uint8Array, b: Uint8Array): boolean { return a.length === b.length && a.every((value, index) => value === b[index]) }
const SPKI_PREFIX = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
