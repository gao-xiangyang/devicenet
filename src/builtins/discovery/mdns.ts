import { createLogger, errorCode } from '../../internal/logger.js'
const log = createLogger('discovery:mdns')
import type * as C from '../../contracts/index.js'
import { Bonjour, type Browser, type Service } from 'bonjour-service'
import { isIP } from 'node:net'

export interface DNMdnsOptions { readonly serviceName: string; readonly ttlMs: number; readonly deviceName?: string; readonly port?: number; readonly host?: string; readonly transport?: string }

const SERVICE_TYPE = 'dsh-net'

export class DNMdnsDiscoveryProvider implements C.DNDiscoveryProvider {
  readonly name: string
  private readonly options: DNMdnsOptions
  private bonjour: Bonjour | undefined
  private browser: Browser | undefined
  private readonly published = new Map<string, ReturnType<Bonjour['publish']>>()
  private endpointDispose: C.Dispose | undefined
  private expiryTimer: ReturnType<typeof setInterval> | undefined
  private publishedKey: string | undefined
  private context: C.DNDiscoveryContext | undefined
  /** Browser callbacks can report one service per interface. Keep every service so
   * the directory receives the merged endpoint set for the device. */
  private readonly records = new Map<string, Map<string, MdnsRecord>>()

  constructor(options: DNMdnsOptions, name = 'mdns') {
    if (!options.serviceName || options.ttlMs <= 0) throw new TypeError('Invalid mDNS options')
    this.options = options
    this.name = name
  }

  async start(context: C.DNDiscoveryContext): Promise<void> {
    log.info('discovery.start')
    if (this.context) return
    this.context = context
    this.bonjour = new Bonjour()
    this.browser = this.bonjour.find({ type: SERVICE_TYPE, protocol: 'tcp' }, (service) => this.announce(service))
    this.browser.on('down', (service: Service) => this.remove(service))
    this.browser.start()
    this.endpointDispose = context.onLocalEndpointsChanged(() => this.refreshPublication())
    this.expiryTimer = setInterval(() => this.expireRecords(), Math.max(250, Math.floor(this.options.ttlMs / 2)))
    this.refreshPublication()
  }

  async stop(): Promise<void> {
    log.info('discovery.stop')
    for (const id of this.records.keys()) this.context?.remove(id)
    this.records.clear()
    this.endpointDispose?.()
    this.endpointDispose = undefined
    if (this.expiryTimer) clearInterval(this.expiryTimer)
    this.expiryTimer = undefined
    this.stopPublication()
    this.browser?.stop()
    this.bonjour?.destroy()
    this.browser = undefined
    this.publishedKey = undefined
    this.bonjour = undefined
    this.context = undefined
  }

  private announce(service: Service): void {
    const context = this.context
    if (!context || service.txt?.id === undefined || service.txt?.pk === undefined) return
    let advertisement: C.DNDeviceAdvertisement
    try { advertisement = decodeAdvertisement(service.txt, service, this.options.ttlMs, undefined, this.options.transport ?? 'tcp') } catch { return }
    try {
      const services = this.records.get(advertisement.id) ?? new Map<string, MdnsRecord>()
      services.set(serviceKey(service), { service, expiresAt: Date.now() + this.options.ttlMs })
      this.records.set(advertisement.id, services)
      context.announce(mergeAdvertisements([...services.values()], this.options.ttlMs, this.options.transport ?? 'tcp'))
    } catch {
      const services = this.records.get(advertisement.id)
      services?.delete(serviceKey(service))
      if (services?.size === 0) this.records.delete(advertisement.id)
    }
  }

  private remove(service: Service): void {
    let id: string | undefined
    try { id = typeof service.txt?.id === 'string' ? service.txt.id : undefined } catch { id = undefined }
    if (!id) return
    const services = this.records.get(id)
    if (!services) return
    services.delete(serviceKey(service))
    if (services.size === 0) {
      this.records.delete(id)
      this.context?.remove(id)
      return
    }
    try { this.context?.announce(mergeAdvertisements([...services.values()], this.options.ttlMs, this.options.transport ?? 'tcp')) } catch (error) { log.debug('announcement.failed code=%s', errorCode(error)) }
  }

  private expireRecords(): void {
    const context = this.context
    if (!context) return
    const now = Date.now()
    for (const [id, services] of [...this.records]) {
      let changed = false
      for (const [key, record] of [...services]) {
        if (record.expiresAt <= now) {
          services.delete(key)
          changed = true
        }
      }
      if (!changed) continue
      if (services.size === 0) {
        this.records.delete(id)
        context.remove(id)
      } else {
        try { context.announce(mergeAdvertisements([...services.values()], this.options.ttlMs, this.options.transport ?? 'tcp')) } catch (error) { log.debug('announcement.failed code=%s', errorCode(error)) }
      }
    }
  }

  private refreshPublication(): void {
    log.debug('publication.refresh')
    const context = this.context
    const bonjour = this.bonjour
    if (!context || !bonjour) return
    const endpoints = this.selectEndpoints(context.getLocalEndpoints())
    if (endpoints.length === 0) {
      this.stopPublication()
      return
    }
    const key = JSON.stringify(endpoints)
    if (key === this.publishedKey) return
    this.stopPublication()
    for (const [index, endpoint] of endpoints.entries()) {
      const address = endpoint.address
      if (!isTcpAddress(address)) continue
      const host = isWildcardHost(this.options.host) ? address.host : (this.options.host ?? address.host)
      if (!isDialableHost(host)) continue
      const name = `${this.options.deviceName ?? this.options.serviceName}-${index}`
      this.published.set(JSON.stringify(endpoint), bonjour.publish({ name, type: SERVICE_TYPE, protocol: 'tcp', port: address.port, host, txt: encodeAdvertisement(context.localIdentity) }))
    }
    this.publishedKey = key
  }

  private stopPublication(): void {
    for (const publication of this.published.values()) publication.stop?.()
    this.published.clear()
    this.publishedKey = undefined
  }

  private selectEndpoints(endpoints: readonly C.DNDeviceEndpoint[]): readonly C.DNDeviceEndpoint[] {
    const transport = this.options.transport ?? 'tcp'
    if (this.options.port !== undefined) {
      const matching = endpoints.filter((endpoint) => endpoint.transport === transport && isTcpAddress(endpoint.address) && endpoint.address.port === this.options.port)
      return matching
    }
    return endpoints.filter((endpoint) => endpoint.transport === transport && isTcpAddress(endpoint.address))
  }
}

function encodeAdvertisement(identity: C.DNDeviceIdentity): Record<string, string> {
  return { v: '1', id: identity.id, pk: Buffer.from(identity.publicKey).toString('base64url') }
}

function decodeAdvertisement(txt: Record<string, unknown>, service: Service, ttlMs: number, expiresAt = Date.now() + ttlMs, transport = 'tcp'): C.DNDeviceAdvertisement {
  if (txt.v !== '1' || typeof txt.id !== 'string' || typeof txt.pk !== 'string') throw new Error('Invalid mDNS TXT record')
  const hosts = [...new Set([...(service.addresses ?? []), service.host].filter((host): host is string => isPublishableHost(host) && isIP(host) === 4))]
  if (hosts.length === 0 || !Number.isInteger(service.port) || service.port <= 0 || service.port > 65535) throw new Error('mDNS service has no dialable address')
  const publicKey = Uint8Array.from(Buffer.from(txt.pk, 'base64url'))
  return { id: txt.id, publicKey, endpoints: hosts.map((host) => ({ transport, address: { host, port: service.port }, expiresAt })), expiresAt, name: service.name }
}

interface MdnsRecord { readonly service: Service; readonly expiresAt: number }

function mergeAdvertisements(records: readonly MdnsRecord[], ttlMs: number, transport: string): C.DNDeviceAdvertisement {
  const first = records[0]!.service
  const payloads = records.map((record) => {
    const advertisement = decodeAdvertisement(record.service.txt ?? {}, record.service, ttlMs, record.expiresAt, transport)
    return { advertisement }
  })
  const firstAdvertisement = payloads[0]!.advertisement
  const endpoints = new Map<string, C.DNDeviceEndpoint>()
  for (const item of payloads) {
    for (const endpoint of item.advertisement.endpoints) {
      const key = `${endpoint.transport}\u0000${JSON.stringify(endpoint.address)}`
      const existing = endpoints.get(key)
      if (!existing || (endpoint.expiresAt ?? 0) > (existing.expiresAt ?? 0)) endpoints.set(key, endpoint)
    }
  }
  return {
    id: firstAdvertisement.id,
    publicKey: Uint8Array.from(firstAdvertisement.publicKey!),
    endpoints: [...endpoints.values()],
    expiresAt: Math.max(...payloads.map(({ advertisement }) => advertisement.expiresAt ?? 0)),
    name: first.name,
  }
}

function serviceKey(service: Service): string {
  return `${service.fqdn ?? service.name}\u0000${service.host ?? ''}\u0000${service.port}`
}

function isWildcardHost(host: string | undefined): boolean {
  return host === undefined || host === '0.0.0.0' || host === '::' || host === '::0'
}

function isTcpAddress(value: unknown): value is { readonly host: string; readonly port: number } {
  return !!value && typeof value === 'object' && typeof (value as { host?: unknown }).host === 'string' && Number.isInteger((value as { port?: unknown }).port) && (value as { port: number }).port > 0 && (value as { port: number }).port <= 65535
}

function isPublishableHost(host: string | undefined): host is string {
  if (!host || isWildcardHost(host) || host === '::1' || host.startsWith('127.')) return false
  return true
}

function isDialableHost(host: string | undefined): host is string {
  return isPublishableHost(host) && isIP(host) === 4
}
