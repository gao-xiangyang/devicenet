import { createLogger, errorCode } from './logger.js'
const log = createLogger('core:directory')
import type * as C from '../contracts/index.js'
import { DNError } from '../errors.js'
import type { Emit, ProviderRef, DiscoveryRecord, EndpointCandidate } from './types.js'
import type { DNIdentityService } from './identity.js'

/** Sources are keyed by registration generation so a re-registered provider never inherits the old one's records. */
function sourceKey(source: ProviderRef): string {
  return `${source.kind}:${source.name}:${source.generation}`
}

export class DNDeviceDirectory {
  private readonly identity: DNIdentityService
  private readonly limits: C.DNNetworkLimits
  private readonly emit: Emit
  private readonly records: Map<C.DeviceId, Map<string, DiscoveryRecord>> = new Map()
  /** Monotonic update counter; "most recent" is decided by this, never by wall-clock time. */
  private sequence = 0
  constructor(identity: DNIdentityService, limits: C.DNNetworkLimits, emit: Emit) {
    this.identity = identity
    this.limits = limits
    this.emit = emit
  }
  /** Replaces this source's record for the device; other sources and their provenance are preserved. */
  announce(source: ProviderRef, advertisement: C.DNDeviceAdvertisement): void {
    log.debug('device.announce source=%j', source.name)
    const { id } = advertisement
    this.identity.validateDeviceId(id)
    if (advertisement.publicKey !== undefined) {
      this.identity.validateIdentity({ id, publicKey: advertisement.publicKey })
    }
    const endpoints = advertisement.endpoints
    if (!Array.isArray(endpoints)) {
      throw new TypeError('DNDeviceAdvertisement.endpoints must be an array')
    }
    if (endpoints.length > this.limits.maxEndpointsPerDevice) {
      throw new DNError('RESOURCE_LIMIT', `Too many endpoints for device ${id}`)
    }
    if (!this.records.has(id) && this.records.size >= this.limits.maxDirectoryEntries) {
      throw new DNError('RESOURCE_LIMIT', 'DNDevice directory is full')
    }
    // The limit bounds the merged view, not each source on its own: a source may not
    // push the union of all sources past the cap. Checked before anything is stored.
    const merged = new Set<string>()
    for (const record of this.recordsOf(id)) {
      if (record.source.kind === source.kind && record.source.name === source.name && record.source.generation === source.generation) continue
      for (const endpoint of record.advertisement.endpoints) merged.add(endpointKey(endpoint))
    }
    for (const endpoint of endpoints) merged.add(endpointKey(endpoint))
    if (merged.size > this.limits.maxEndpointsPerDevice) {
      throw new DNError('RESOURCE_LIMIT', `Merged endpoints for device ${id} exceed the limit`)
    }
    const now = Date.now()
    const previous = this.records.get(id)
    const key = sourceKey(source)
    const old = previous?.get(key)
    // Identical content republishes no event, but it is still the latest word from
    // this source, so the record's recency is refreshed. An expired record must be
    // republished even by identical content, or the device would stay dead.
    if (old && previous && !isExpired(old.advertisement.expiresAt, now) && sameAdvertisement(old.advertisement, advertisement)) {
      previous.set(key, { ...old, updatedAt: now, sequence: ++this.sequence })
      return
    }
    const bySource = previous ?? new Map<string, DiscoveryRecord>()
    // The directory keeps its own copy so later mutation of the caller's objects cannot reach the records.
    const stored: DiscoveryRecord = {
      source: { ...source },
      advertisement: {
        ...advertisement,
        ...(advertisement.publicKey === undefined ? {} : { publicKey: Uint8Array.from(advertisement.publicKey) }),
        ...(advertisement.presence === undefined ? {} : { presence: { ...advertisement.presence } }),
        endpoints: advertisement.endpoints.map((endpoint) => cloneEndpoint(endpoint)),
      },
      firstSeen: old?.firstSeen ?? now,
      updatedAt: now,
      sequence: ++this.sequence,
    }
    bySource.set(key, stored)
    this.records.set(id, bySource)
    this.emit({ type: 'device-updated', device: this.snapshot(id, bySource) })
  }
  /** Removes only this source/device pair. */
  remove(source: ProviderRef, id: C.DeviceId): void {
    const bySource = this.records.get(id)
    if (!bySource?.delete(sourceKey(source))) return
    this.settle(id, bySource)
  }
  /** Removes every record published by this registration generation. */
  removeSource(source: ProviderRef): void {
    const key = sourceKey(source)
    for (const [id, bySource] of this.records) {
      if (bySource.delete(key)) this.settle(id, bySource)
    }
  }
  /** Drops the device when its last source is gone, otherwise republishes the merged view. */
  private settle(id: C.DeviceId, bySource: Map<string, DiscoveryRecord>): void {
    if (bySource.size === 0) {
      this.records.delete(id)
      log.info('device.removed peer=%s', id)
      this.emit({ type: 'device-removed', deviceId: id })
    } else {
      this.emit({ type: 'device-updated', device: this.snapshot(id, bySource) })
    }
  }
  /** Merged, detached view of every source that currently publishes this device. */
  get(id: C.DeviceId): C.DNDevice | undefined {
    const bySource = this.records.get(id)
    return bySource ? this.snapshot(id, bySource) : undefined
  }
  list(): readonly C.DNDevice[] {
    return [...this.records].map(([id, bySource]) => this.snapshot(id, bySource))
  }
  /** Unexpired endpoints with the sources that vouch for them. Provenance only; this never grants trust. */
  getCandidates(id: C.DeviceId): readonly EndpointCandidate[] {
    const now = Date.now()
    const merged = new Map<string, EndpointCandidate & { sources: ProviderRef[] }>()
    for (const record of this.recordsOf(id)) {
      if (isExpired(record.advertisement.expiresAt, now)) continue
      for (const endpoint of record.advertisement.endpoints) {
        if (isExpired(endpoint.expiresAt, now)) continue
        const key = endpointKey(endpoint)
        const existing = merged.get(key)
        if (existing) existing.sources.push(record.source)
        else merged.set(key, { deviceId: id, endpoint: { ...endpoint }, sources: [record.source] })
      }
    }
    // Every returned object is a copy; mutating the result cannot reach the directory's records.
    return [...merged.values()].map((candidate) => ({
      deviceId: candidate.deviceId,
      endpoint: cloneEndpoint(candidate.endpoint),
      sources: candidate.sources.map((source) => ({ ...source })),
    }))
  }
  /** Names of the sources currently publishing the device. */
  getSources(id: C.DeviceId): readonly string[] {
    return [...new Set(this.recordsOf(id).map((record) => record.source.name))]
  }
  getDiscoveryState(id: C.DeviceId): C.DNDeviceState['discovery'] {
    const records = this.recordsOf(id)
    if (records.length === 0) return { sources: [] }
    return {
      sources: this.getSources(id),
      firstSeen: Math.min(...records.map((record) => record.firstSeen)),
      lastSeen: Math.max(...records.map((record) => record.updatedAt)),
    }
  }
  /** The most recently updated unexpired external hint; undefined means no evidence, which callers report as unknown. */
  getPresence(id: C.DeviceId): C.DNDeviceState['presence'] {
    const now = Date.now()
    let best: { record: DiscoveryRecord; hint: C.PresenceHint } | undefined
    for (const record of this.recordsOf(id)) {
      // An expired record is no evidence at all, whatever presence it still carries.
      if (isExpired(record.advertisement.expiresAt, now)) continue
      const hint = record.advertisement.presence
      if (!hint || isExpired(hint.expiresAt, now)) continue
      if (!best || record.sequence > best.record.sequence) best = { record, hint }
    }
    return best ? { ...best.hint, source: best.record.source.name } : undefined
  }
  /** Drops expired source records and expired endpoints independently. */
  expire(now: number): void {
    for (const [id, bySource] of [...this.records]) {
      let changed = false
      for (const [key, record] of [...bySource]) {
        if (isExpired(record.advertisement.expiresAt, now)) {
          bySource.delete(key)
          changed = true
        } else {
          const endpoints = record.advertisement.endpoints.filter((endpoint) => !isExpired(endpoint.expiresAt, now))
          if (endpoints.length !== record.advertisement.endpoints.length) {
            bySource.set(key, { ...record, advertisement: { ...record.advertisement, endpoints } })
            changed = true
          }
        }
      }
      if (changed) this.settle(id, bySource)
    }
  }
  dispose(): void {
    this.records.clear()
  }
  private recordsOf(id: C.DeviceId): DiscoveryRecord[] {
    return [...this.records.get(id)?.values() ?? []]
  }
  /**
   * Builds a fresh object on every call: the caller can hold or mutate it without
   * affecting the directory, and later directory changes do not alter it.
   */
  private snapshot(id: C.DeviceId, bySource: Map<string, DiscoveryRecord>): C.DNDevice {
    const records = [...bySource.values()]
    const newest = [...records].sort((a, b) => b.sequence - a.sequence)
    const endpoints = new Map<string, C.DNDeviceEndpoint>()
    for (const record of records) {
      for (const endpoint of record.advertisement.endpoints) endpoints.set(endpointKey(endpoint), cloneEndpoint(endpoint))
    }
    const publicKey = records.map((record) => record.advertisement.publicKey).find((key) => key !== undefined)
    const name = newest.map((record) => record.advertisement.name).find((value) => value !== undefined)
    return {
      id,
      sources: [...new Set(records.map((record) => record.source.name))],
      endpoints: [...endpoints.values()],
      ...(publicKey ? { publicKey: Uint8Array.from(publicKey) } : {}),
      ...(name !== undefined ? { name } : {}),
    }
  }
}

function isExpired(expiresAt: number | undefined, now: number): boolean {
  return expiresAt !== undefined && expiresAt <= now
}

/** Core never interprets an endpoint address, so equal means same transport type and deeply equal address. */
function endpointKey(endpoint: C.DNDeviceEndpoint): string {
  return `${endpoint.transport}\u0000${stableStringify(endpoint.address)}`
}

function stableStringify(value: unknown, seen = new Set<object>(), depth = 0): string {
  if (depth > 16) throw new DNError('RESOURCE_LIMIT', 'Endpoint address is too deeply nested')
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new DNError('ENDPOINT_INVALID', 'Endpoint address contains a non-finite number')
    return JSON.stringify(value)
  }
  if (typeof value !== 'object') throw new DNError('ENDPOINT_INVALID', 'Endpoint address must contain JSON data')
  if (seen.has(value)) throw new DNError('ENDPOINT_INVALID', 'Endpoint address contains a cycle')
  const prototype = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) throw new DNError('ENDPOINT_INVALID', 'Endpoint address must be plain JSON data')
  seen.add(value)
  const result = Array.isArray(value)
    ? `[${value.map((item) => stableStringify(item, seen, depth + 1)).join(',')}]`
    : `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item, seen, depth + 1)}`).join(',')}}`
  seen.delete(value)
  if (Buffer.byteLength(result, 'utf8') > 16 * 1024) throw new DNError('RESOURCE_LIMIT', 'Endpoint address is too large')
  return result
}

function cloneEndpoint(endpoint: C.DNDeviceEndpoint): C.DNDeviceEndpoint {
  const encoded = stableStringify(endpoint.address)
  return { ...endpoint, address: JSON.parse(encoded) as unknown }
}

/** Announcing the same content twice must not produce a second event. */
function sameAdvertisement(a: C.DNDeviceAdvertisement, b: C.DNDeviceAdvertisement): boolean {
  return a.name === b.name
    && a.expiresAt === b.expiresAt
    && a.presence?.status === b.presence?.status
    && a.presence?.expiresAt === b.presence?.expiresAt
    && bytesEqual(a.publicKey, b.publicKey)
    && a.endpoints.length === b.endpoints.length
    && a.endpoints.every((endpoint, index) => endpointKey(endpoint) === endpointKey(b.endpoints[index]!)
      && endpoint.expiresAt === b.endpoints[index]!.expiresAt)
}

function bytesEqual(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  return a.every((byte, index) => byte === b[index])
}
