/** Shared types. No transport-specific dependencies. */

export type DeviceId = string
export type ProtocolId = string
export type TransportType = string // globally agreed, versioned wire compatibility ID
export type Dispose = () => void | Promise<void>
export type Direction = 'inbound' | 'outbound'
export type ConnectionUsage = 'shared' | 'dedicated'
export type ConnectionPolicy = 'auto' | ConnectionUsage
export interface DialOptions {
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}
export interface DNReconnectOptions {
  readonly enabled?: boolean
  readonly initialDelayMs?: number
  readonly maxDelayMs?: number
  readonly maxAttempts?: number
}
/** Callable disposer; ready rejects on failed/cancelled registration. */
export interface DNProviderRegistration extends Dispose {
  readonly ready: Promise<void>
}
export type DNErrorCode =
  | 'NOT_READY' | 'NETWORK_STOPPED' | 'PROVIDER_DUPLICATE'
  | 'PROVIDER_NOT_READY' | 'PROVIDER_UNAVAILABLE' | 'PROVIDER_FAILED'
  | 'DEVICE_NOT_FOUND' | 'NO_ENDPOINT' | 'ENDPOINT_INVALID'
  | 'TRANSPORT_UNAVAILABLE' | 'CONNECTION_POLICY_UNSUPPORTED'
  | 'CONNECT_TIMEOUT' | 'CONNECTION_FAILED' | 'CONNECTION_LOST'
  | 'IDENTITY_MISMATCH' | 'TRUST_DENIED' | 'TRUST_EXPIRED'
  | 'BINDING_REJECTED' | 'PROTOCOL_DUPLICATE' | 'PROTOCOL_UNSUPPORTED'
  | 'CHANNEL_CLOSED' | 'CHANNEL_REJECTED' | 'CHANNEL_BUSY'
  | 'FRAME_INVALID' | 'MESSAGE_TOO_LARGE' | 'RESOURCE_LIMIT' | 'CANCELLED'
export interface DNNetworkFailure {
  readonly code: DNErrorCode
  readonly message: string // sanitized diagnostic; never serialize secrets/stack
}
export type CloseInfo =
  | { readonly kind: 'normal' }
  | { readonly kind: 'aborted'; readonly error: DNNetworkFailure }
