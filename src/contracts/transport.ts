import type { Duplex } from 'node:stream'
import type { DeviceId, TransportType, ConnectionUsage, DialOptions, CloseInfo, Dispose, NetworkFailure, ProtocolId } from './common.js'
import type { DeviceIdentity, DeviceEndpoint, IdentityKeyHolder } from './device.js'
import type { ConnectionPathInfo } from './network.js'

/** Reliable, ordered, byte-mode, bounded buffering, full duplex with half-close.
 * An abnormal reset/disconnect must surface as error, never success EOF.
 * Transport owns liveness; an idle application stream is not a dead peer. */
export type ByteChannel = Duplex
export interface ConnectionBinding {
  readonly group: string
  readonly usage: ConnectionUsage
}
export interface TransportCapabilities {
  /** Can open several independent business streams on the same logical connection. */
  readonly multiplex: boolean
  /** Can reserve a fresh logical connection exclusively for one business channel. */
  readonly dedicated: boolean
}
export interface TransportDialContext extends DialOptions {
  readonly localIdentity: DeviceIdentity
  readonly expectedPeer: DeviceId
  readonly binding: ConnectionBinding
}
export interface TransportContext {
  readonly signal: AbortSignal
  readonly localIdentity: DeviceIdentity
  readonly localKey: IdentityKeyHolder
  /** Authenticated inbound connection. Register close/stream hooks immediately, then
   * check local Trust and binding. Resolve on local acceptance only. Never wait
   * for the dialing Core to finish its own authorization. Provider returns acceptance
   * to the remote dialer only after this resolves; rejection closes the carrier. */
  accept(connection: TransportConnection): Promise<void>
  /** Atomically replace this Provider's endpoint snapshot. Returned disposer is revision-scoped. */
  publishEndpoints(endpoints: readonly DeviceEndpoint[]): Dispose
}
export interface InboundStream {
  readonly protocol: ProtocolId
  readonly signal: AbortSignal // request/connection cancellation; no business bytes before acceptance
  /** One-shot approval: responds to opener and returns exclusively owned Duplex. */
  accept(): Promise<ByteChannel>
  /** One-shot rejection: communicates a sanitized reason; no business data delivery. */
  reject(error: NetworkFailure): Promise<void>
}
export type InboundStreamHandler = (request: InboundStream) => void | Promise<void>
export interface TransportConnection {
  /** Unique within this Provider registration generation; Core assigns its own global-local ID. */
  readonly id: string
  readonly remoteIdentity: DeviceIdentity
  /** Authenticated binding agreed by both peers; Core still checks policy. */
  readonly binding: ConnectionBinding
  readonly capabilities: TransportCapabilities
  /** Provider-reported path diagnostics. Unknown is used when the underlying stack does not expose a selected path. */
  readonly path?: ConnectionPathInfo
  /** Settles exactly once, including termination before Core attaches listeners. Never rejects. */
  readonly closed: Promise<CloseInfo>
  /** Only succeeds after remote Protocol admission, with a new exclusively owned Duplex.
   * Provider gates outgoing open until its connection acceptance reply is sent.
   * Dedicated allows exactly one business stream, opened by the connection dialer. */
  openStream(protocol: ProtocolId, options?: DialOptions): Promise<ByteChannel>
  /** One handler, install before local Trust awaits. Buffer only bounded pending
   * open metadata, never business payload; reject on timeout/overflow/closure.
   * Opening must not await the remote business handler's completion. */
  onStream(handler: InboundStreamHandler): Dispose
  close(): Promise<void>
  abort(error?: Error): void
}
export interface TransportProvider {
  readonly name: string // unique local instance name, used by ChannelOptions and routes
  readonly type: TransportType // compatible Endpoint and wire protocol family/version
  readonly capabilities: TransportCapabilities
  /** Synchronous local matching only: no I/O, credentials exchange or permission grants. */
  canDial(endpoint: DeviceEndpoint): boolean
  start(context: TransportContext): void | Promise<void>
  /** Always create a fresh pending logical connection, never return a pooled connection.
   *  Resolve after authentication, binding confirmation and remote accept().
   * Do not wait for the dialing Core's local Trust. Abort on rejection/deadline. */
  dial(endpoint: DeviceEndpoint, context: TransportDialContext): Promise<TransportConnection>
  stop(): void | Promise<void>
}
