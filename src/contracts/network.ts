import type { DeviceId, ProtocolId, TransportType, Direction, ConnectionUsage, CloseInfo, NetworkFailure, Dispose, ProviderRegistration, DialOptions } from './common.js'
import type { Device, DeviceState, DeviceIdentity, DeviceEndpoint, DeviceAdvertisement, IdentityStore } from './device.js'
import type { DiscoveryProvider, ManualDiscovery } from './discovery.js'
import type { TrustProvider, LocalTrust } from './trust.js'
import type { TransportProvider } from './transport.js'
import type { Channel, ChannelOptions, ChannelInfo, ChannelHandler } from './channel.js'

export interface ConnectionInfo {
  readonly id: string
  readonly deviceId: DeviceId
  readonly transport: string // local instance name
  readonly transportType: TransportType
  readonly direction: Direction
  readonly state: 'pending' | 'connected' | 'closing' | 'closed'
  readonly usage: ConnectionUsage | 'pending'
  readonly group?: string
  readonly trustExpiresAt?: number
  readonly path?: ConnectionPathInfo
}
export interface ConnectionPathInfo {
  readonly kind: 'direct' | 'relay' | 'unknown'
  readonly mechanism?: string
}
export type NetworkEvent =
  | { readonly type: 'device-updated'; readonly device: Device }
  | { readonly type: 'device-removed'; readonly deviceId: DeviceId }
  | { readonly type: 'local-endpoints-updated'; readonly endpoints: readonly DeviceEndpoint[] }
  | { readonly type: 'connection-opened'; readonly connection: ConnectionInfo }
  | { readonly type: 'connection-closed'; readonly connection: ConnectionInfo; readonly reason: CloseInfo }
  | { readonly type: 'channel-opened'; readonly channel: ChannelInfo }
  | { readonly type: 'channel-closed'; readonly channel: ChannelInfo; readonly reason: CloseInfo }
  | { readonly type: 'trust-changed'; readonly deviceId: DeviceId }
  | { readonly type: 'provider-error'; readonly provider: string; readonly error: NetworkFailure }
  | { readonly type: 'connection-failed'; readonly deviceId: DeviceId; readonly endpoint?: DeviceEndpoint;
      readonly error: NetworkFailure; readonly retryable: boolean }
export interface DeviceNetwork {
  readonly ready: Promise<void>
  readonly localIdentity: DeviceIdentity
  listDevices(): readonly Device[]
  getDevice(id: DeviceId): Device | undefined
  getLocalEndpoints(): readonly DeviceEndpoint[]
  getConnections(deviceId?: DeviceId): readonly ConnectionInfo[]
  getChannels(deviceId?: DeviceId): readonly ChannelInfo[]
  getDeviceState(deviceId: DeviceId): DeviceState
  openChannel(deviceId: DeviceId, protocol: ProtocolId, options?: ChannelOptions): Promise<Channel>
  handle(protocol: ProtocolId, handler: ChannelHandler): Dispose
  registerDiscovery(provider: DiscoveryProvider): ProviderRegistration
  registerTrust(provider: TrustProvider): ProviderRegistration
  registerTransport(provider: TransportProvider): ProviderRegistration
  subscribe(listener: (event: NetworkEvent) => void): Dispose
}
export interface ConnectOptions extends DialOptions {
  readonly group?: string
  readonly transport?: string
}
export interface DeviceNetworkRuntime extends DeviceNetwork {
  /** Real facade with only DeviceNetwork operations. Do not merely cast runtime as DeviceNetwork. */
  readonly api: DeviceNetwork
  start(): Promise<void>
  stop(): Promise<void>
  connect(deviceId: DeviceId, options?: ConnectOptions): Promise<ConnectionInfo>
  disconnect(deviceId: DeviceId): Promise<void>
  revalidateTrust(deviceId?: DeviceId): Promise<void>
  addDevice(device: DeviceAdvertisement): void
  removeDevice(deviceId: DeviceId): void
  trust(deviceId: DeviceId, publicKey?: Uint8Array): Promise<void>
  revokeTrust(deviceId: DeviceId): Promise<void>
}
export interface GroupRoute {
  readonly transports?: readonly string[] // allowed local Provider names
  readonly transportOrder?: readonly string[] // preferred local Provider names
}
export interface NetworkLimits {
  readonly maxConnections: number
  readonly maxConnectionsPerDevice: number
  readonly maxPendingAdmissions: number
  readonly maxConcurrentDials: number
  readonly maxChannelsPerConnection: number
  readonly maxChannels: number
  readonly maxGroupsPerDevice: number
  readonly maxPendingWriteBytesPerChannel: number
  readonly maxPendingWriteBytesTotal: number
  readonly maxReadBufferBytesPerChannel: number
  readonly maxReadBufferBytesTotal: number // Core-owned queues; Provider caps its own buffers separately
  readonly maxDirectoryEntries: number
  readonly maxEndpointsPerDevice: number
  readonly maxProtocolLength: number
  readonly maxGroupLength: number
  readonly dialTimeoutMs: number
  readonly admissionTimeoutMs: number
  readonly openStreamTimeoutMs: number
  readonly closeTimeoutMs: number
  readonly trustTimeoutMs: number
}
export interface CoreOptions {
  readonly identityStore: IdentityStore
  readonly groups?: Readonly<Record<string, GroupRoute>>
  readonly limits?: Partial<NetworkLimits>
  /** Optional same-instance management targets; must also be registered via the ordinary APIs. */
  readonly manualDiscovery?: ManualDiscovery
  readonly localTrust?: LocalTrust
}
