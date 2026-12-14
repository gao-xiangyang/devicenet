import type { DeviceId, Direction, Dispose, TransportType } from './common.js'
import type { DNDeviceIdentity } from './device.js'

export type DNTrustDecision =
  | { readonly kind: 'allow'; readonly expiresAt?: number }
  | { readonly kind: 'deny'; readonly reason?: string }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'not-applicable' }
export interface DNTrustContext {
  readonly direction: Direction // direction of connection establishment, not individual stream
  readonly transportType: TransportType // wire compatibility family/version
  readonly providerName: string // local registration name
  readonly group: string
  readonly sourceIds: readonly string[]
  readonly signal: AbortSignal
}
export interface DNTrustProvider {
  /** Stable name for the same policy authority. Do not reuse for unrelated authority. */
  readonly name: string
  authorize(peer: DNDeviceIdentity, context: DNTrustContext): DNTrustDecision | Promise<DNTrustDecision>
  onChanged?(listener: (deviceId?: DeviceId) => void): Dispose
}

export interface DNLocalTrustRecord {
  readonly deviceId: DeviceId
  readonly publicKey?: Uint8Array
}
export interface DNTrustStore {
  loadLocal(): Promise<readonly DNLocalTrustRecord[]>
  saveLocal(records: readonly DNLocalTrustRecord[]): Promise<void>
}
export interface DNLocalTrust extends DNTrustProvider {
  trust(deviceId: DeviceId, publicKey?: Uint8Array): Promise<void>
  revoke(deviceId: DeviceId): Promise<void>
}
