import { createLogger, errorCode } from '../../internal/logger.js'
const log = createLogger('trust:local')
/** Local explicit trust backed by a public-key-bound store. */
import type * as C from '../../contracts/index.js'
import { DNError } from '../../errors.js'
import { deriveDeviceId, PUBLIC_KEY_BYTES } from '../../internal/identity.js'

export class DNLocalTrustProvider implements C.DNLocalTrust {
  private readonly store: C.DNTrustStore
  readonly name: string
  private readonly records = new Map<C.DeviceId, C.DNLocalTrustRecord>()
  private readonly listeners = new Set<(id?: C.DeviceId) => void>()
  private writeChain: Promise<void> = Promise.resolve()
  private initialized = false
  constructor(store: C.DNTrustStore, name = 'local-trust') {
    this.store = store
    this.name = name
  }
  /** Called by composition root before registration. */
  async init(): Promise<void> {
    log.info('trust.init')
    if (this.initialized) return
    this.records.clear()
    for (const record of await this.store.loadLocal()) {
      validateDeviceId(record.deviceId)
      if (record.publicKey === undefined) throw new TypeError(`Trusted record ${record.deviceId} is missing a public key`)
      if (record.publicKey.length !== PUBLIC_KEY_BYTES) throw new TypeError('Trusted public key must be 32 bytes')
      if (deriveDeviceId(record.publicKey) !== record.deviceId) {
        throw new DNError('IDENTITY_MISMATCH', `Trusted public key does not match device id ${record.deviceId}`)
      }
      this.records.set(record.deviceId, copyRecord(record))
    }
    this.initialized = true
  }
  async trust(id: C.DeviceId, publicKey?: Uint8Array): Promise<void> {
    log.debug('trust.request')
    this.assertInitialized()
    validateDeviceId(id)
    if (publicKey === undefined) throw new TypeError('Local trust requires a public key')
    if (publicKey.length !== PUBLIC_KEY_BYTES) throw new TypeError('Trusted public key must be 32 bytes')
    if (deriveDeviceId(publicKey) !== id) throw new DNError('IDENTITY_MISMATCH', 'Trusted public key does not match device id')
    await this.enqueue(async () => {
      const next = new Map(this.records)
      next.set(id, { deviceId: id, publicKey: Uint8Array.from(publicKey) })
      await this.persist(next)
      this.records.clear()
      for (const [deviceId, record] of next) this.records.set(deviceId, copyRecord(record))
      this.notify(id)
    })
  }
  async revoke(id: C.DeviceId): Promise<void> {
    log.debug('trust.revoke.request')
    this.assertInitialized()
    validateDeviceId(id)
    await this.enqueue(async () => {
      if (!this.records.has(id)) return
      const next = new Map(this.records)
      next.delete(id)
      await this.persist(next)
      this.records.clear()
      for (const [deviceId, record] of next) this.records.set(deviceId, copyRecord(record))
      this.notify(id)
    })
  }
  authorize(peer: C.DNDeviceIdentity, _context: C.DNTrustContext): C.DNTrustDecision {
    this.assertInitialized()
    const record = this.records.get(peer.id)
    if (!record) return { kind: 'not-applicable' }
    const publicKey = record.publicKey!
    if (!bytesEqual(publicKey, peer.publicKey)) return { kind: 'deny', reason: 'Trusted public key mismatch' }
    return { kind: 'allow' }
  }
  isTrusted(deviceId: C.DeviceId, publicKey: Uint8Array): boolean {
    this.assertInitialized()
    const record = this.records.get(deviceId)
    return record !== undefined && bytesEqual(record.publicKey!, publicKey)
  }
  onChanged(listener: (id?: C.DeviceId) => void): C.Dispose {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private async persist(records = this.records): Promise<void> {
    await this.store.saveLocal([...records.values()].map(copyRecord))
  }
  private enqueue(operation: () => Promise<void>): Promise<void> {
    const task = this.writeChain.then(operation)
    this.writeChain = task.catch(() => {})
    return task
  }
  private notify(id: C.DeviceId): void {
    log.info('trust.changed peer=%s', id)
    for (const listener of [...this.listeners]) {
      try { listener(id) } catch { log.error('trust.listener.failed') }
    }
  }
  private assertInitialized(): void {
    if (!this.initialized) throw new DNError('NOT_READY', 'Local trust provider is not initialized')
  }
}

function validateDeviceId(id: C.DeviceId): void {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new TypeError('DeviceId must be 64 lowercase hex characters')
}
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index])
}
function copyRecord(record: C.DNLocalTrustRecord): C.DNLocalTrustRecord {
  return { deviceId: record.deviceId, publicKey: Uint8Array.from(record.publicKey!) }
}
