import type * as C from '../contracts/index.js'
import type { ManagedConnection } from './managed-connection.js'
import type { IdentityService } from './identity.js'
import type { DeviceDirectory } from './directory.js'
import type { ProviderRegistry } from './providers.js'
import type { TrustManager } from './trust.js'
import type { ProtocolRegistry } from './protocol.js'

export type Emit = (event: C.NetworkEvent) => void
export type ProviderKind = 'discovery' | 'trust' | 'transport'
export type ProviderStatus = 'registered' | 'starting' | 'ready' | 'stopping' | 'failed' | 'stopped'
export type RuntimeStatus = 'created' | 'starting' | 'ready' | 'stopping' | 'stopped' | 'failed'
export type ManagedState = 'pending' | 'connected' | 'closing' | 'closed'
export interface ProviderRef {
  readonly kind: ProviderKind
  readonly name: string
  readonly generation: number
}
export interface ProviderEntry<P> {
  readonly ref: ProviderRef
  readonly provider: P
  readonly signal: AbortSignal
  readonly ready: Promise<void>
  state: ProviderStatus
  readonly controller: AbortController
  readonly resolveReady: () => void
  readonly rejectReady: (error: Error) => void
  stopPromise?: Promise<void>
  changeDispose?: C.Dispose
}
export type TransportEntry = ProviderEntry<C.TransportProvider>
export type TrustEntry = ProviderEntry<C.TrustProvider>
export type DiscoveryEntry = ProviderEntry<C.DiscoveryProvider>
export interface DiscoveryRecord {
  readonly source: ProviderRef
  readonly advertisement: C.DeviceAdvertisement
  readonly firstSeen: number
  readonly updatedAt: number
  /** Per-directory update counter. Orders announcements deterministically where wall-clock ties cannot. */
  readonly sequence: number
}
export interface EndpointCandidate {
  readonly deviceId: C.DeviceId
  readonly endpoint: C.DeviceEndpoint
  readonly sources: readonly ProviderRef[]
}
export interface TrustScope {
  readonly direction: C.Direction
  readonly transportType: C.TransportType
  readonly providerName: string
  readonly group: string
}
export interface Authorization {
  readonly peer: C.DeviceIdentity
  readonly scope: TrustScope
  readonly revision: number // evaluation generation; check against current policy state
  readonly deviceRevision: number // device-specific policy generation
  readonly expiresAt?: number
}
export interface NormalizedChannelOptions {
  readonly policy: C.ConnectionPolicy
  readonly group: string
  readonly transport?: string
  readonly signal?: AbortSignal
  readonly deadline: number // monotonic, absolute deadline within this process
}
export interface ConnectionCandidate {
  readonly entry: TransportEntry
  readonly endpoint: C.DeviceEndpoint
  readonly binding: C.ConnectionBinding
}
export interface ConnectionExpectation {
  readonly deviceId: C.DeviceId
  readonly binding: C.ConnectionBinding
}
export interface ChannelSlot {
  readonly id: string
  readonly direction: C.Direction
  readonly signal: AbortSignal
  /** One-shot release; removes the slot or attached channel from its owner. */
  release(): void
}
export interface ChannelLease {
  readonly connection: ManagedConnection
  readonly slot: ChannelSlot
}
export interface ProtocolEntry {
  readonly protocol: C.ProtocolId
  readonly generation: number
  readonly handler: C.ChannelHandler
  readonly signal: AbortSignal
  readonly controller: AbortController
}
export interface DuplexChannelOptions {
  readonly id: string
  readonly deviceId: C.DeviceId
  readonly connectionId: string
  readonly protocol: C.ProtocolId
  readonly group: string
  readonly direction: C.Direction
  readonly openedAt: number
  readonly signal: AbortSignal
  readonly closeTimeoutMs: number
  readonly maxPendingWriteBytes: number
  readonly maxReadBufferBytes: number
  /** Throws on revoked/expired authorization or closed ownership. */
  assertUsable(): void
  /** Reserve against the runtime-wide limit before copying or queuing. */
  reserveWriteBytes(bytes: number): () => void
  /** Core-owned read buffering only; the Provider has independent limits. */
  reserveReadBytes(bytes: number): () => void
  onClosed(reason: C.CloseInfo): void
}
export interface RegistryHooks {
  acceptConnection(entry: TransportEntry, connection: C.TransportConnection): Promise<void>
  transportStopping(ref: ProviderRef): Promise<void>
  /** Mark affected grants stale synchronously; return promise for resulting cleanup. */
  trustChanged(deviceId?: C.DeviceId): Promise<void>
  emit: Emit
}
export interface ConnectionManagerOptions {
  readonly identity: IdentityService
  readonly directory: DeviceDirectory
  readonly providers: ProviderRegistry
  readonly trust: TrustManager
  readonly protocols: ProtocolRegistry
  readonly groups: Readonly<Record<string, C.GroupRoute>>
  readonly limits: C.NetworkLimits
  readonly emit: Emit
  readonly signal: AbortSignal
}

/** An in-flight shared dial is owned by the manager, not one caller's signal. */
export interface PendingDial {
  readonly result: Promise<ManagedConnection>
  readonly controller: AbortController
  readonly deadline: number
  waiters: number
}
