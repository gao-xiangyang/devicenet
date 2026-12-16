import { createLogger, errorCode } from './logger.js'
const log = createLogger('core:identity')
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, timingSafeEqual, type KeyObject } from 'node:crypto'
import type * as C from '../contracts/index.js'
import { DNError } from '../errors.js'
import { attachNativeKey } from './native-identity.js'

/** Raw Ed25519 public key length. The public contract carries only these bytes, never DER. */
export const PUBLIC_KEY_BYTES = 32
/**
 * DeviceId = lowercase hex of SHA-256 over the 32 raw public key bytes.
 * Self-certifying: anyone with the id can recompute it from the public key.
 */
export function deriveDeviceId(publicKey: Uint8Array): C.DeviceId {
  return createHash('sha256').update(publicKey).digest('hex')
}

/**
 * Structural check only. Node's key import accepts zero, low-order and over-long
 * inputs, so it cannot be used here; whether a key is honest is decided by
 * signature verification during the handshake, not by this function.
 */
function isCanonicalPublicKey(publicKey: Uint8Array): boolean {
  return publicKey.length === PUBLIC_KEY_BYTES
}

/** Accepts only a non-empty PKCS#8 DER Ed25519 private key; anything else is a failed store. */
function parseStored(serialized: Uint8Array): KeyObject {
  if (serialized.length === 0) {
    throw new DNError('PROVIDER_FAILED', 'Stored identity file is empty')
  }
  let privateKey: KeyObject
  try {
    privateKey = createPrivateKey({ key: Buffer.from(serialized), format: 'der', type: 'pkcs8' })
  } catch {
    throw new DNError('PROVIDER_FAILED', 'Stored identity key cannot be parsed')
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new DNError('PROVIDER_FAILED', 'Stored identity key is not Ed25519')
  }
  return privateKey
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index])
}

export class DNIdentityService {
  private readonly store: C.DNIdentityStore
  private identity: C.DNDeviceIdentity | undefined
  private keyHolder: C.DNIdentityKeyHolder | undefined
  private privateKey: KeyObject | undefined
  private initializing: Promise<void> | undefined
  private disposed = false
  constructor(store: C.DNIdentityStore) { this.store = store }
  /** Loads the stored identity or creates one. A key that cannot be persisted fails init rather than silently changing the device id later. */
  init(): Promise<void> {
    if (this.identity) return Promise.resolve()
    if (this.disposed) return Promise.reject(new DNError('NETWORK_STOPPED', 'DNIdentityService is disposed'))
    this.initializing ??= this.initialize().finally(() => { this.initializing = undefined })
    return this.initializing
  }
  private async initialize(): Promise<void> {
    log.debug('identity.initialize')
    const stored = await this.store.load()
    if (stored) return this.adopt(parseStored(stored))
    const created = generateKeyPairSync('ed25519').privateKey
    const serialized = new Uint8Array(created.export({ type: 'pkcs8', format: 'der' }))
    try {
      await this.store.save(serialized)
    } catch (error) {
      // A store that refuses to overwrite signals EEXIST when another first start
      // already created the key. Anything else is a real failure.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    // The store is the only authority on which key survives, so re-read and use whatever is there.
    const settled = await this.store.load()
    if (!settled?.length) throw new DNError('PROVIDER_FAILED', 'Identity store did not return the newly saved key')
    const persisted = settled
    this.adopt(bytesEqual(persisted, serialized) ? created : parseStored(persisted))
  }
  private adopt(privateKey: KeyObject): void {
    log.debug('identity.adopt')
    // dispose() may have run while the key was being generated or persisted.
    if (this.disposed) return
    const publicKey = createPublicKey(privateKey)
    const raw = new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }).subarray(-PUBLIC_KEY_BYTES))
    this.identity = { id: deriveDeviceId(raw), publicKey: raw }
    this.privateKey = privateKey
    const keyHolder: C.DNIdentityKeyHolder = {
      // Reads the field on every call so dispose() takes effect for already-issued holders.
      sign: async (data: Uint8Array): Promise<Uint8Array> => {
        const key = this.privateKey
        if (!key) throw new DNError('NETWORK_STOPPED', 'DNIdentityService is disposed')
        return Uint8Array.from(sign(null, data, key))
      },
    }
    this.keyHolder = keyHolder
    attachNativeKey(keyHolder, privateKey)
  }
  /** Returns a defensive copy of the public identity. */
  getIdentity(): C.DNDeviceIdentity {
    const current = this.identity
    if (!current) throw new DNError('NOT_READY', 'DNIdentityService is not initialized')
    return { id: current.id, publicKey: Uint8Array.from(current.publicKey) }
  }
  /** Only the trusted transport context receives the signer. */
  getKeyHolder(): C.DNIdentityKeyHolder {
    if (!this.keyHolder) throw new DNError('NOT_READY', 'DNIdentityService is not initialized')
    return this.keyHolder
  }
  /** Validates the canonical public key and its binding to the device id; transport-specific ids are never accepted. */
  validateIdentity(identity: C.DNDeviceIdentity): C.DNDeviceIdentity {
    if (!identity || !isCanonicalPublicKey(identity.publicKey)) {
      throw new TypeError('DNDeviceIdentity.publicKey must be 32 raw bytes')
    }
    this.validateDeviceId(identity.id)
    if (identity.id !== deriveDeviceId(identity.publicKey)) {
      throw new DNError('IDENTITY_MISMATCH', 'DNDevice id is not derived from the public key')
    }
    return { id: identity.id, publicKey: Uint8Array.from(identity.publicKey) }
  }
  validateDeviceId(id: C.DeviceId): void {
    if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) {
      throw new TypeError('DeviceId must be 64 lowercase hex characters')
    }
  }
  /** Rejects identity/public key mismatch after actual provider authentication. */
  assertExpected(actual: C.DNDeviceIdentity, expectedId: C.DeviceId, expectedPublicKey?: Uint8Array): void {
    const verified = this.validateIdentity(actual)
    const keyMatches = expectedPublicKey === undefined
      || (expectedPublicKey.length === verified.publicKey.length
        && timingSafeEqual(Buffer.from(verified.publicKey), Buffer.from(expectedPublicKey)))
    if (verified.id !== expectedId || !keyMatches) {
      throw new DNError('IDENTITY_MISMATCH', 'Authenticated identity does not match the expected device')
    }
  }
  /** Releases key handles; private material is never exposed. */
  dispose(): void {
    this.identity = undefined
    this.keyHolder = undefined
    this.privateKey = undefined
    this.disposed = true
  }
}
