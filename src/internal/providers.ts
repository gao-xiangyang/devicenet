import { createLogger, errorCode } from './logger.js'
const log = createLogger('core:provider')
import type * as C from '../contracts/index.js'
import { DNError } from '../errors.js'
import type { ProviderRef, ProviderEntry, TransportEntry, TrustEntry, DiscoveryEntry, RegistryHooks } from './types.js'
import type { DNIdentityService } from './identity.js'
import type { DNDeviceDirectory } from './directory.js'

export class DNProviderRegistry {
  private readonly identity: DNIdentityService
  private readonly directory: DNDeviceDirectory
  private readonly limits: C.DNNetworkLimits
  private readonly discoveries = new Map<string, DiscoveryEntry>()
  private readonly trusts = new Map<string, TrustEntry>()
  private readonly transports = new Map<string, TransportEntry>()
  private readonly endpoints = new Map<string, { generation: number; revision: number; values: readonly C.DNDeviceEndpoint[] }>()
  private readonly localEndpointListeners = new Set<() => void>()
  private hooks: RegistryHooks | undefined
  private started = false
  private stopped = false
  private readonly generations = new Map<string, number>()

  constructor(identity: DNIdentityService, directory: DNDeviceDirectory, limits: C.DNNetworkLimits) {
    this.identity = identity
    this.directory = directory
    this.limits = limits
  }

  async start(hooks: RegistryHooks): Promise<void> {
    if (this.stopped) throw new DNError('NETWORK_STOPPED', 'Provider registry is stopped')
    if (this.started) return
    this.hooks = hooks
    this.started = true
    const entries = [...this.trusts.values(), ...this.transports.values(), ...this.discoveries.values()]
    const results = await Promise.allSettled(entries.map((entry) => this.startEntry(entry.ref)))
    const failure = results.find((result, index) => result.status === 'rejected' && entries[index]!.ref.kind !== 'discovery')
    if (failure?.status === 'rejected') throw failure.reason instanceof Error ? failure.reason : new Error(String(failure.reason))
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    const entries = [...this.transports.values(), ...this.discoveries.values(), ...this.trusts.values()]
    await Promise.all(entries.reverse().map((entry) => this.stopEntry(entry.ref)))
    this.hooks = undefined
    this.started = false
    this.localEndpointListeners.clear()
  }

  registerDiscovery(provider: C.DNDiscoveryProvider): C.DNProviderRegistration { return this.register('discovery', provider.name, provider) }
  registerTrust(provider: C.DNTrustProvider): C.DNProviderRegistration { return this.register('trust', provider.name, provider) }
  registerTransport(provider: C.DNTransportProvider): C.DNProviderRegistration { return this.register('transport', provider.name, provider) }

  getTrustProviders(): readonly TrustEntry[] { return [...this.trusts.values()].filter((entry) => entry.state === 'ready' && !entry.signal.aborted) }
  hasFailedTrustProvider(): boolean { return [...this.trusts.values()].some((entry) => entry.state === 'failed') }
  getTransports(): readonly TransportEntry[] { return [...this.transports.values()].filter((entry) => entry.state === 'ready' && !entry.signal.aborted) }
  isRegistered(kind: ProviderRef['kind'], provider: unknown): boolean {
    const map = this.mapFor(kind)
    return [...map.values()].some((entry) => entry.provider === provider && entry.state !== 'stopped' && entry.state !== 'failed')
  }
  matchTransports(endpoint: C.DNDeviceEndpoint): readonly TransportEntry[] {
    return this.getTransports().filter((entry) => {
      if (entry.provider.type !== endpoint.transport) return false
      try { return entry.provider.canDial(endpoint) } catch { log.error('provider.canDial.failed name=%j', entry.ref.name); return false }
    })
  }
  isCurrent(ref: ProviderRef): boolean {
    const entry = this.getEntry(ref)
    return !!entry && entry.ref.generation === ref.generation && entry.state !== 'stopped' && entry.state !== 'failed' && !entry.signal.aborted
  }
  getLocalEndpoints(): readonly C.DNDeviceEndpoint[] {
    this.expireEndpoints(Date.now())
    const values: C.DNDeviceEndpoint[] = []
    for (const snapshot of this.endpoints.values()) values.push(...snapshot.values.map((endpoint) => cloneEndpoint(endpoint)))
    return values
  }
  onLocalEndpointsChanged(listener: () => void): C.Dispose {
    this.localEndpointListeners.add(listener)
    return () => { this.localEndpointListeners.delete(listener) }
  }

  private register<K extends ProviderRef['kind'], P extends C.DNDiscoveryProvider | C.DNTrustProvider | C.DNTransportProvider>(kind: K, name: string, provider: P): C.DNProviderRegistration {
    if (typeof name !== 'string' || name.length === 0) throw new TypeError('Provider name must be non-empty')
    if (this.stopped) {
      const ready = Promise.reject(new DNError('NETWORK_STOPPED', 'Provider registry is stopped'))
      ready.catch(() => {})
      return Object.assign(() => {}, { ready })
    }
    const map = this.mapFor(kind) as Map<string, ProviderEntry<P>>
    if (map.has(name)) throw new DNError('PROVIDER_DUPLICATE', `Provider is already registered: ${name}`)
    const generation = (this.generations.get(`${kind}:${name}`) ?? 0) + 1
    this.generations.set(`${kind}:${name}`, generation)
    const controller = new AbortController()
    let resolveReady!: () => void
    let rejectReady!: (error: Error) => void
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
    ready.catch(() => {})
    const ref = { kind, name, generation } as ProviderRef
    const entry = {
      ref,
      provider,
      signal: controller.signal,
      ready,
      state: 'registered' as const,
      controller,
      resolveReady,
      rejectReady,
    } as ProviderEntry<P>
    map.set(name, entry)
    log.info('provider.register kind=%s name=%j generation=%d', kind, name, generation)
    let disposePromise: Promise<void> | undefined
    const dispose = () => {
      disposePromise ??= this.stopEntry(ref)
      return disposePromise
    }
    if (this.started) void this.startEntry(ref).catch(() => {})
    return Object.assign(dispose, { ready })
  }

  private mapFor(kind: ProviderRef['kind']): Map<string, ProviderEntry<unknown>> {
    if (kind === 'discovery') return this.discoveries as Map<string, ProviderEntry<unknown>>
    if (kind === 'trust') return this.trusts as Map<string, ProviderEntry<unknown>>
    return this.transports as Map<string, ProviderEntry<unknown>>
  }
  private getEntry(ref: ProviderRef): ProviderEntry<unknown> | undefined {
    const entry = this.mapFor(ref.kind).get(ref.name)
    return entry?.ref.generation === ref.generation ? entry : undefined
  }
  private async startEntry(ref: ProviderRef): Promise<void> {
    const entry = this.getEntry(ref)
    if (!entry) return
    if (entry.state === 'ready') return entry.ready
    if (entry.state !== 'registered') return entry.ready
    entry.state = 'starting'
    log.info('provider.start kind=%s name=%j', ref.kind, ref.name)
    try {
      if (ref.kind === 'trust') {
        const trust = entry as TrustEntry
        trust.changeDispose = trust.provider.onChanged?.((deviceId) => {
          if (this.hooks) void this.hooks.trustChanged(deviceId).catch(() => {})
        })
      } else if (ref.kind === 'discovery') {
        await (entry as DiscoveryEntry).provider.start(this.createDiscoveryContext(entry as DiscoveryEntry))
      } else {
        await (entry as TransportEntry).provider.start(this.createTransportContext(entry as TransportEntry))
      }
      if (!this.isCurrent(ref)) throw new DNError('PROVIDER_FAILED', 'Provider was stopped during startup')
      entry.state = 'ready'
      log.info('provider.ready kind=%s name=%j', ref.kind, ref.name)
      if (ref.kind === 'trust' && this.hooks) await this.hooks.trustChanged().catch(() => {})
      entry.resolveReady()
      return entry.ready
    } catch (error) {
      entry.state = 'failed'
      log.error('provider.start.failed kind=%s name=%j code=%s', ref.kind, ref.name, errorCode(error))
      entry.controller.abort()
      const failure = error instanceof Error ? error : new Error(String(error))
      this.hooks?.emit({ type: 'provider-error', provider: ref.name, error: { code: 'PROVIDER_FAILED', message: failure.message } })
      if (ref.kind === 'trust' && this.hooks) await this.hooks.trustChanged().catch(() => {})
      entry.rejectReady(failure)
      throw failure
    }
  }
  private async stopEntry(ref: ProviderRef): Promise<void> {
    const entry = this.getEntry(ref)
    if (!entry || entry.state === 'stopped') return
    if (entry.stopPromise) return entry.stopPromise
    entry.stopPromise = this.stopEntryOnce(entry, ref)
    return entry.stopPromise
  }
  private async stopEntryOnce(entry: ProviderEntry<unknown>, ref: ProviderRef): Promise<void> {
    entry.state = 'stopping'
    entry.controller.abort()
    let failure: Error | undefined
    const recordFailure = (error: unknown) => { if (!failure) failure = error instanceof Error ? error : new Error(String(error)) }
    if (ref.kind === 'trust' && this.hooks) await this.hooks.trustChanged().catch(() => {})
    try { this.removeEndpoints(ref) } catch (error) { recordFailure(error) }
    try { if (ref.kind === 'discovery') this.directory.removeSource(ref) } catch (error) { recordFailure(error) }
    try { if (ref.kind === 'transport') await this.hooks?.transportStopping(ref) } catch (error) { recordFailure(error) }
    try { await entry.changeDispose?.() } catch (error) { recordFailure(error) }
    try {
      if (ref.kind === 'discovery') await (entry as DiscoveryEntry).provider.stop()
      else if (ref.kind === 'transport') await (entry as TransportEntry).provider.stop()
    } catch (error) { recordFailure(error) }
    entry.state = 'stopped'
    log.info('provider.stopped kind=%s name=%j', ref.kind, ref.name)
    entry.rejectReady(new DNError('PROVIDER_UNAVAILABLE', `Provider stopped: ${ref.name}`))
    const map = this.mapFor(ref.kind)
    if (map.get(ref.name) === entry) map.delete(ref.name)
    if (failure) { log.error('provider.stop.failed code=%s', errorCode(failure)); throw failure }
  }
  private publishEndpoints(ref: ProviderRef, values: readonly C.DNDeviceEndpoint[]): C.Dispose {
    const entry = this.getEntry(ref)
    if (!entry || ref.kind !== 'transport') return () => {}
    const transport = (entry as TransportEntry).provider
    const checked = values.map((endpoint) => {
      if (endpoint.transport !== transport.type) throw new DNError('ENDPOINT_INVALID', `Endpoint type does not match provider ${ref.name}`)
      return cloneEndpoint(endpoint)
    })
    if (checked.length > this.limits.maxEndpointsPerDevice) throw new DNError('RESOURCE_LIMIT', 'Too many local endpoints')
    const previous = this.endpoints.get(ref.name)
    const revision = (previous?.revision ?? 0) + 1
    this.endpoints.set(ref.name, { generation: ref.generation, revision, values: checked })
    log.debug('endpoints.publish provider=%j count=%d', ref.name, checked.length)
    this.notifyLocalEndpoints()
    let active = true
    return () => {
      if (!active) return
      active = false
      const current = this.endpoints.get(ref.name)
      if (current?.generation !== ref.generation || current.revision !== revision) return
      this.endpoints.delete(ref.name)
      this.notifyLocalEndpoints()
    }
  }
  private removeEndpoints(ref: ProviderRef): void {
    const current = this.endpoints.get(ref.name)
    if (current?.generation !== ref.generation) return
    if (this.endpoints.delete(ref.name)) this.notifyLocalEndpoints()
  }
  private expireEndpoints(now: number): void {
    let changed = false
    for (const [name, snapshot] of this.endpoints) {
      const values = snapshot.values.filter((endpoint) => endpoint.expiresAt === undefined || endpoint.expiresAt > now)
      if (values.length !== snapshot.values.length) {
        changed = true
        this.endpoints.set(name, { generation: snapshot.generation, revision: snapshot.revision + 1, values })
      }
    }
    if (changed) this.notifyLocalEndpoints()
  }
  private notifyLocalEndpoints(): void { for (const listener of [...this.localEndpointListeners]) { try { listener() } catch { /* observers are isolated */ } } }
  private createDiscoveryContext(entry: DiscoveryEntry): C.DNDiscoveryContext {
    return {
      signal: entry.signal,
      localIdentity: this.identity.getIdentity(),
      getLocalEndpoints: () => this.getLocalEndpoints(),
      onLocalEndpointsChanged: (listener) => this.onLocalEndpointsChanged(listener),
      announce: (device) => { if (this.isCurrent(entry.ref)) this.directory.announce(entry.ref, device) },
      remove: (deviceId) => { if (this.isCurrent(entry.ref)) this.directory.remove(entry.ref, deviceId) },
    }
  }
  private createTransportContext(entry: TransportEntry): C.DNTransportContext {
    return {
      signal: entry.signal,
      localIdentity: this.identity.getIdentity(),
      localKey: this.identity.getKeyHolder(),
      accept: (connection) => {
        if (!this.isCurrent(entry.ref)) return Promise.reject(new DNError('PROVIDER_UNAVAILABLE', 'Transport provider is no longer active'))
        const hooks = this.hooks
        if (!hooks) return Promise.reject(new DNError('NOT_READY', 'Provider registry is not started'))
        return hooks.acceptConnection(entry, connection)
      },
      publishEndpoints: (endpoints) => this.publishEndpoints(entry.ref, endpoints),
    }
  }
}

function cloneEndpoint(endpoint: C.DNDeviceEndpoint): C.DNDeviceEndpoint {
  let address: string
  try { address = JSON.stringify(endpoint.address) } catch (error) { throw new DNError('ENDPOINT_INVALID', 'Endpoint address cannot be serialized', { cause: error }) }
  if (address === undefined || Buffer.byteLength(address, 'utf8') > 16 * 1024) throw new DNError('RESOURCE_LIMIT', 'Endpoint address is too large')
  return { ...endpoint, address: JSON.parse(address) as unknown }
}
