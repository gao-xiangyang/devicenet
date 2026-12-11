import type * as C from '../contracts/index.js'
import { NetworkError } from '../errors.js'
import type { RuntimeStatus } from './types.js'
import { IdentityService } from './identity.js'
import { DeviceDirectory } from './directory.js'
import { ProviderRegistry } from './providers.js'
import { TrustManager } from './trust.js'
import { ProtocolRegistry } from './protocol.js'
import { ConnectionManager } from './connection.js'

export class NetworkRuntime implements C.DeviceNetworkRuntime {
  private readonly options: C.CoreOptions
  private readonly limits: C.NetworkLimits
  private readonly controller = new AbortController()
  private readonly listeners = new Set<(event: C.NetworkEvent) => void>()
  private readonly identity: IdentityService
  private readonly directory: DeviceDirectory
  private readonly providers: ProviderRegistry
  private readonly trustManager: TrustManager
  private readonly protocols: ProtocolRegistry
  private readonly connections: ConnectionManager
  private readonly disposeLocalEndpointEvents: C.Dispose
  private _status: RuntimeStatus = 'created'
  private startTask: Promise<void> | undefined
  private stopTask: Promise<void> | undefined
  private directoryExpireTimer: ReturnType<typeof setInterval> | undefined
  private resolveReady!: () => void
  private rejectReady!: (error: Error) => void
  readonly ready: Promise<void>
  readonly api: C.DeviceNetwork

  constructor(options: C.CoreOptions, limits: C.NetworkLimits) {
    this.options = options
    this.limits = limits
    this.ready = new Promise<void>((resolve, reject) => { this.resolveReady = resolve; this.rejectReady = reject })
    this.ready.catch(() => {})
    const emit = (event: C.NetworkEvent) => this.emit(event)
    this.identity = new IdentityService(options.identityStore)
    this.directory = new DeviceDirectory(this.identity, limits, emit)
    this.providers = new ProviderRegistry(this.identity, this.directory, limits)
    this.disposeLocalEndpointEvents = this.providers.onLocalEndpointsChanged(() => {
      this.emit({ type: 'local-endpoints-updated', endpoints: this.providers.getLocalEndpoints() })
    })
    this.trustManager = new TrustManager(this.providers, this.directory, limits, emit)
    this.protocols = new ProtocolRegistry(limits)
    this.connections = new ConnectionManager({
      identity: this.identity,
      directory: this.directory,
      providers: this.providers,
      trust: this.trustManager,
      protocols: this.protocols,
      groups: options.groups ?? {},
      limits,
      emit,
      signal: this.controller.signal,
    })
    this.api = this.createFacade()
  }

  get localIdentity(): C.DeviceIdentity { return this.identity.getIdentity() }
  get status(): RuntimeStatus { return this._status }
  async start(): Promise<void> {
    if (this._status === 'ready') return
    if (this._status === 'starting') return this.startTask!
    if (this._status === 'stopping' || this._status === 'stopped' || this._status === 'failed') throw new NetworkError('NETWORK_STOPPED', 'Network runtime cannot be started again')
    this._status = 'starting'
    const task = this.startInternal()
    this.startTask = task
    try { await task } finally { if (this.startTask === task) this.startTask = undefined }
  }
  async stop(): Promise<void> {
    if (this._status === 'stopped') return
    if (this._status === 'stopping') return this.stopTask!
    this._status = 'stopping'
    this.controller.abort()
    this.trustManager.invalidate()
    const task = this.stopInternal()
    this.stopTask = task
    try { await task } finally { if (this.stopTask === task) this.stopTask = undefined }
  }
  private async startInternal(): Promise<void> {
    try {
      await this.identity.init()
      this.assertStarting()
      await this.providers.start({
        acceptConnection: (entry, connection) => this.connections.accept(entry, connection),
        transportStopping: (ref) => this.connections.closeProviderConnections(ref),
        trustChanged: (deviceId) => this.connections.revalidate(deviceId),
        emit: (event) => this.emit(event),
      })
      this.assertStarting()
      this._status = 'ready'
      this.directoryExpireTimer = setInterval(() => this.directory.expire(Date.now()), 30_000)
      this.resolveReady()
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      if (this._status === 'starting') this._status = 'failed'
      this.rejectReady(failure)
      await this.connections.stop().catch(() => {})
      await this.protocols.stop().catch(() => {})
      await this.providers.stop().catch(() => {})
      throw failure
    }
  }
  private async stopInternal(): Promise<void> {
    const errors: Error[] = []
    const cleanup = async (operation: () => Promise<void>): Promise<void> => {
      try { await operation() } catch (error) { errors.push(error instanceof Error ? error : new Error(String(error))) }
    }
    await cleanup(() => this.connections.stop())
    await cleanup(() => this.protocols.stop())
    await cleanup(() => this.providers.stop())
    if (this.directoryExpireTimer) clearInterval(this.directoryExpireTimer)
    this.directoryExpireTimer = undefined
    this.trustManager.dispose()
    this.directory.dispose()
    this.disposeLocalEndpointEvents()
    this.identity.dispose()
    this.rejectReady(new NetworkError('NETWORK_STOPPED', 'Network runtime stopped before becoming ready'))
    this._status = 'stopped'
    if (errors.length > 0) throw errors[0]
  }
  private assertStarting(): void {
    if (this._status !== 'starting') throw new NetworkError('NETWORK_STOPPED', 'Network runtime stopped during startup')
  }
  listDevices(): readonly C.Device[] { this.assertReady(); this.directory.expire(Date.now()); return this.directory.list() }
  getDevice(id: C.DeviceId): C.Device | undefined { this.assertReady(); this.directory.expire(Date.now()); return this.directory.get(id) }
  getDeviceState(id: C.DeviceId): C.DeviceState {
    this.assertReady()
    this.directory.expire(Date.now())
    const connection = this.connections.getDeviceStatus(id)
    const trust = this.trustManager.getSummary(id)
    return {
      deviceId: id,
      discovery: this.directory.getDiscoveryState(id),
      trust: trust.trust,
      ...(trust.trustExpiresAt === undefined ? {} : { trustExpiresAt: trust.trustExpiresAt }),
      connection: connection.connection,
      ...(connection.lastError === undefined ? {} : { lastError: connection.lastError }),
      ...(this.directory.getPresence(id) ? { presence: this.directory.getPresence(id) } : {}),
    }
  }
  getLocalEndpoints(): readonly C.DeviceEndpoint[] { this.assertReady(); return this.providers.getLocalEndpoints() }
  getConnections(id?: C.DeviceId): readonly C.ConnectionInfo[] { this.assertReady(); return this.connections.getConnections(id) }
  getChannels(id?: C.DeviceId): readonly C.ChannelInfo[] { this.assertReady(); return this.connections.getChannels(id) }
  openChannel(id: C.DeviceId, protocol: C.ProtocolId, options?: C.ChannelOptions): Promise<C.Channel> { this.assertReady(); this.directory.expire(Date.now()); return this.connections.openChannel(id, protocol, options) }
  handle(protocol: C.ProtocolId, handler: C.ChannelHandler): C.Dispose { return this.protocols.register(protocol, handler) }
  registerDiscovery(provider: C.DiscoveryProvider): C.ProviderRegistration { return this.providers.registerDiscovery(provider) }
  registerTrust(provider: C.TrustProvider): C.ProviderRegistration { return this.providers.registerTrust(provider) }
  registerTransport(provider: C.TransportProvider): C.ProviderRegistration { return this.providers.registerTransport(provider) }
  subscribe(listener: (event: C.NetworkEvent) => void): C.Dispose {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  connect(id: C.DeviceId, options?: C.ConnectOptions): Promise<C.ConnectionInfo> { this.assertReady(); this.directory.expire(Date.now()); return this.connections.connect(id, options) }
  disconnect(id: C.DeviceId): Promise<void> { this.assertReady(); return this.connections.disconnect(id) }
  revalidateTrust(id?: C.DeviceId): Promise<void> { this.assertReady(); return this.connections.revalidate(id) }
  addDevice(device: C.DeviceAdvertisement): void {
    this.assertReady()
    const manual = this.options.manualDiscovery
    if (!manual || !this.providers.isRegistered('discovery', manual)) throw new NetworkError('PROVIDER_UNAVAILABLE', 'Configured manual discovery provider is not registered')
    manual.add(device)
  }
  removeDevice(id: C.DeviceId): void {
    this.assertReady()
    const manual = this.options.manualDiscovery
    if (!manual || !this.providers.isRegistered('discovery', manual)) throw new NetworkError('PROVIDER_UNAVAILABLE', 'Configured manual discovery provider is not registered')
    manual.remove(id)
  }
  trust(id: C.DeviceId, publicKey?: Uint8Array): Promise<void> {
    this.assertReady()
    const local = this.options.localTrust
    if (!local || !this.providers.isRegistered('trust', local)) return Promise.reject(new NetworkError('PROVIDER_UNAVAILABLE', 'Configured local trust provider is not registered'))
    return local.trust(id, publicKey).then(() => this.revalidateTrust(id))
  }
  revokeTrust(id: C.DeviceId): Promise<void> {
    this.assertReady()
    const local = this.options.localTrust
    if (!local || !this.providers.isRegistered('trust', local)) return Promise.reject(new NetworkError('PROVIDER_UNAVAILABLE', 'Configured local trust provider is not registered'))
    return local.revoke(id).then(() => this.revalidateTrust(id))
  }
  private createFacade(): C.DeviceNetwork {
    const runtime = this
    return {
      get ready() { return runtime.ready },
      get localIdentity() { return runtime.localIdentity },
      listDevices: () => runtime.listDevices(),
      getDevice: (id) => runtime.getDevice(id),
      getLocalEndpoints: () => runtime.getLocalEndpoints(),
      getConnections: (id) => runtime.getConnections(id),
      getChannels: (id) => runtime.getChannels(id),
      getDeviceState: (id) => runtime.getDeviceState(id),
      openChannel: (id, protocol, options) => runtime.openChannel(id, protocol, options),
      handle: (protocol, handler) => runtime.handle(protocol, handler),
      registerDiscovery: (provider) => runtime.registerDiscovery(provider),
      registerTrust: (provider) => runtime.registerTrust(provider),
      registerTransport: (provider) => runtime.registerTransport(provider),
      subscribe: (listener) => runtime.subscribe(listener),
    }
  }
  private assertReady(): void {
    if (this._status !== 'ready') throw new NetworkError(this._status === 'stopped' ? 'NETWORK_STOPPED' : 'NOT_READY', 'Network runtime is not ready')
  }
  private emit(event: C.NetworkEvent): void {
    for (const listener of [...this.listeners]) {
      try { listener(event) } catch { /* event observers are isolated */ }
    }
  }
}
