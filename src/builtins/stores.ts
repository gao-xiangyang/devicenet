import { createLogger, errorCode } from '../internal/logger.js'
const log = createLogger('storage')
/** File-backed stores. The private key is written atomically with owner-only mode; no secret in public diagnostics. */
import * as fs from 'node:fs/promises'
import * as fsSync from 'node:fs'
import { setTimeout } from 'node:timers/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type * as C from '../contracts/index.js'
import { deriveDeviceId, PUBLIC_KEY_BYTES } from '../internal/identity.js'
import { DNError } from '../errors.js'
import { validateDeviceAdvertisement } from '../utilities/qr.js'

const LINK_RETRIES = 5
const LINK_RETRY_MS = 20

/** Private key file: owner-only mode, created atomically and never overwritten, so neither a crash
 *  nor a concurrent first start can leave a truncated or replaced key. */
export class DNFileIdentityStore implements C.DNIdentityStore {
  private readonly path: string
  constructor(path: string) { this.path = path }
  async load(): Promise<Uint8Array | undefined> {
    log.debug('identity.load')
    try {
      return new Uint8Array(await fs.readFile(this.path))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }
  /**
   * Creates the key file but never replaces an existing one. Hard-linking a finished
   * temporary file is atomic: exactly one of several concurrent first starts wins and
   * the rest get EEXIST, which the caller treats as "another writer got there first"
   * and adopts whatever is on disk. A rename could not give that guarantee, because
   * it silently overwrites a key that another process has already started using.
   */
  async save(serializedPrivateKey: Uint8Array): Promise<void> {
    log.debug('identity.save')
    const temporary = `${this.path}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temporary, serializedPrivateKey, { mode: 0o600 })
      await this.linkWhenFree(temporary)
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {})
      throw error
    }
    // The link succeeded: target and temporary are two names for one file. Keep only the target.
    await fs.rm(temporary, { force: true })
  }
  /**
   * On Windows a link onto a name that another handle is holding open fails with
   * EPERM or EBUSY for as long as that lasts. The condition is transient, unlike
   * EEXIST, so only those two are retried.
   */
  private async linkWhenFree(temporary: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.link(temporary, this.path)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if ((code !== 'EPERM' && code !== 'EBUSY') || attempt >= LINK_RETRIES) throw error
        await setTimeout(LINK_RETRY_MS)
      }
    }
  }
}

export class DNFileManualDeviceStore implements C.DNManualDeviceStore {
  private readonly path: string
  constructor(path: string) { this.path = path }
  load(): readonly C.DNDeviceAdvertisement[] {
    log.debug('devices.load')
    try {
      const text = fsSync.readFileSync(this.path, 'utf8') as string
      const value = JSON.parse(text) as unknown
      if (!Array.isArray(value)) throw new Error('Manual device store must contain an array')
      return value.map(parseAdvertisement).map(validateDeviceAdvertisement)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw corruptStore(this.path, error)
    }
  }
  save(records: readonly C.DNDeviceAdvertisement[]): void {
    log.debug('devices.save count=%d', records.length)
    const serialized = records.map((record) => serializeAdvertisement(record))
    const directory = path.dirname(this.path)
    fsSync.mkdirSync(directory, { recursive: true })
    const temporary = `${this.path}.${randomUUID()}.tmp`
    try {
      fsSync.writeFileSync(temporary, JSON.stringify(serialized), { encoding: 'utf8', mode: 0o600 })
      fsSync.renameSync(temporary, this.path)
    } catch (error) {
      fsSync.rmSync(temporary, { force: true })
      throw error
    }
  }
}

export class DNFileTrustStore implements C.DNTrustStore {
  private readonly path: string
  constructor(path: string) { this.path = path }
  async loadLocal(): Promise<readonly C.DNLocalTrustRecord[]> {
    log.debug('trust.load')
    try {
      const text = await fs.readFile(this.path, 'utf8')
      const value = JSON.parse(text) as unknown
      if (!Array.isArray(value)) throw new Error('Trust store must contain an array')
      return value.map(parseTrustRecord)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw corruptStore(this.path, error)
    }
  }
  async saveLocal(records: readonly C.DNLocalTrustRecord[]): Promise<void> {
    log.debug('trust.save count=%d', records.length)
    const serialized = records.map((record) => serializeTrustRecord(record))
    await fs.mkdir(path.dirname(this.path), { recursive: true })
    const temporary = `${this.path}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temporary, JSON.stringify(serialized), { encoding: 'utf8', mode: 0o600 })
      await fs.rename(temporary, this.path)
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {})
      throw error
    }
  }
}

function serializeAdvertisement(record: C.DNDeviceAdvertisement): Record<string, unknown> {
  return {
    ...record,
    publicKey: record.publicKey ? Buffer.from(record.publicKey).toString('base64url') : undefined,
  }
}

function parseAdvertisement(value: unknown): C.DNDeviceAdvertisement {
  if (!value || typeof value !== 'object') throw new Error('Invalid manual device record')
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || !Array.isArray(record.endpoints)) throw new Error('Invalid manual device record')
  const publicKey = record.publicKey === undefined ? undefined : decodeBytes(record.publicKey, 'publicKey')
  return {
    id: record.id,
    ...(typeof record.name === 'string' ? { name: record.name } : {}),
    ...(publicKey ? { publicKey } : {}),
    endpoints: record.endpoints as C.DNDeviceEndpoint[],
    ...(typeof record.expiresAt === 'number' ? { expiresAt: record.expiresAt } : {}),
    ...(record.presence && typeof record.presence === 'object' ? { presence: record.presence as C.PresenceHint } : {}),
  }
}

function serializeTrustRecord(record: C.DNLocalTrustRecord): Record<string, unknown> {
  return { deviceId: record.deviceId, publicKey: record.publicKey ? Buffer.from(record.publicKey).toString('base64url') : undefined }
}

function parseTrustRecord(value: unknown): C.DNLocalTrustRecord {
  if (!value || typeof value !== 'object') throw new Error('Invalid trust record')
  const record = value as Record<string, unknown>
  if (typeof record.deviceId !== 'string' || !/^[0-9a-f]{64}$/.test(record.deviceId)) throw new Error('Invalid trust record device id')
  if (record.publicKey === undefined) throw new Error('Trust record is missing a public key')
  const publicKey = decodeBytes(record.publicKey, 'publicKey')
  if (publicKey.length !== PUBLIC_KEY_BYTES || deriveDeviceId(publicKey) !== record.deviceId) throw new Error('Trust record public key does not match device id')
  return {
    deviceId: record.deviceId,
    publicKey,
  }
}

function decodeBytes(value: unknown, label: string): Uint8Array {
  if (typeof value !== 'string') throw new Error(`Invalid ${label}`)
  const bytes = Uint8Array.from(Buffer.from(value, 'base64url'))
  if (bytes.length !== 32) throw new Error(`Invalid ${label}`)
  return bytes
}

function corruptStore(file: string, error: unknown): DNError {
  log.error('store.corrupt code=%s', errorCode(error))
  const reason = error instanceof Error ? error.message : String(error)
  return new DNError('ENDPOINT_INVALID', `${path.resolve(file)}: ${reason}`, { cause: error })
}
