import type { Duplex } from 'node:stream'
import type { DeviceId, TransportType, ConnectionUsage, DialOptions, CloseInfo, Dispose, DNNetworkFailure, ProtocolId } from './common.js'
import type { DNDeviceIdentity, DNDeviceEndpoint, DNIdentityKeyHolder } from './device.js'
import type { DNConnectionPathInfo } from './network.js'

/** Reliable, ordered, byte-mode, bounded buffering, full duplex with half-close.
 * An abnormal reset/disconnect must surface as error, never success EOF.
 * Transport owns liveness; an idle application stream is not a dead peer. */
export type DNChannelIO = Duplex
export interface DNConnectionBinding {
  readonly group: string
  readonly usage: ConnectionUsage
}
export interface DNTransportCapabilities {
  /** Can open several independent business streams on the same logical connection. */
  readonly multiplex: boolean
  /** Can reserve a fresh logical connection exclusively for one business channel. */
  readonly dedicated: boolean
}
export interface DNTransportDialContext extends DialOptions {
  readonly localIdentity: DNDeviceIdentity
  readonly expectedPeer: DeviceId
  readonly binding: DNConnectionBinding
}
export interface DNTransportContext {
  readonly signal: AbortSignal
  readonly localIdentity: DNDeviceIdentity
  readonly localKey: DNIdentityKeyHolder
  /** Authenticated inbound connection. Register close/stream hooks immediately, then
   * check local Trust and binding. Resolve on local acceptance only. Never wait
   * for the dialing Core to finish its own authorization. Provider returns acceptance
   * to the remote dialer only after this resolves; rejection closes the carrier. */
  /** Rejecting this Promise leaves the carrier available for the Provider to
   * send its transport-level rejection before it closes the carrier. */
  accept(connection: DNTransportConnection): Promise<void>
  /** Atomically replace this Provider's endpoint snapshot. Returned disposer is revision-scoped. */
  publishEndpoints(endpoints: readonly DNDeviceEndpoint[]): Dispose
}
export interface DNInboundChannel {
  readonly protocol: ProtocolId
  readonly signal: AbortSignal // request/connection cancellation; no business bytes before acceptance
  /** One-shot approval: responds to opener and returns exclusively owned Duplex. */
  accept(): Promise<DNChannelIO>
  /** One-shot rejection: communicates a sanitized reason; no business data delivery. */
  reject(error: DNNetworkFailure): Promise<void>
}
export type DNInboundChannelHandler = (request: DNInboundChannel) => void | Promise<void>
export interface DNTransportConnection {
  /** Unique within this Provider registration generation; Core assigns its own global-local ID. */
  readonly id: string
  readonly remoteIdentity: DNDeviceIdentity
  /** Authenticated binding agreed by both peers; Core still checks policy. */
  readonly binding: DNConnectionBinding
  readonly capabilities: DNTransportCapabilities
  /** Provider-reported path diagnostics. Unknown is used when the underlying stack does not expose a selected path. */
  readonly path?: DNConnectionPathInfo
  /** Settles exactly once, including termination before Core attaches listeners. Never rejects. */
  readonly closed: Promise<CloseInfo>
  /** Only succeeds after remote Protocol admission, with a new exclusively owned Duplex.
   * Provider gates outgoing open until its connection acceptance reply is sent.
   * Dedicated allows exactly one business stream, opened by the connection dialer. */
  openChannel(protocol: ProtocolId, options?: DialOptions): Promise<DNChannelIO>
  /** One handler, install before local Trust awaits. Buffer only bounded pending
   * open metadata, never business payload; reject on timeout/overflow/closure.
   * Opening must not await the remote business handler's completion. */
  onChannel(handler: DNInboundChannelHandler): Dispose
  close(): Promise<void>
  abort(error?: Error): void
}
export interface DNTransportProvider {
  readonly name: string // unique local instance name, used by DNChannelOptions and routes
  readonly type: TransportType // compatible Endpoint and wire protocol family/version
  readonly capabilities: DNTransportCapabilities
  /** Synchronous local matching only: no I/O, credentials exchange or permission grants. */
  canDial(endpoint: DNDeviceEndpoint): boolean
  start(context: DNTransportContext): void | Promise<void>
  /** Always create a fresh pending logical connection, never return a pooled connection.
   *  Resolve after authentication, binding confirmation and remote accept().
   * Do not wait for the dialing Core's local Trust. Abort on rejection/deadline. */
  dial(endpoint: DNDeviceEndpoint, context: DNTransportDialContext): Promise<DNTransportConnection>
  stop(): void | Promise<void>
}
