import type { DeviceId, Direction, Dispose, TransportType } from './common.js'
import type { DeviceIdentity } from './device.js'

export type TrustDecision =
  | { readonly kind: 'allow'; readonly expiresAt?: number }
  | { readonly kind: 'deny'; readonly reason?: string }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'not-applicable' }
export interface TrustContext {
  readonly direction: Direction // direction of connection establishment, not individual stream
  readonly transportType: TransportType // wire compatibility family/version
  readonly providerName: string // local registration name
  readonly group: string
  readonly sourceIds: readonly string[]
  readonly signal: AbortSignal
}
export interface TrustProvider {
  /** Stable name for the same policy authority. Do not reuse for unrelated authority. */
  readonly name: string
  authorize(peer: DeviceIdentity, context: TrustContext): TrustDecision | Promise<TrustDecision>
  onChanged?(listener: (deviceId?: DeviceId) => void): Dispose
}

export interface LocalTrustRecord {
  readonly deviceId: DeviceId
  readonly publicKey?: Uint8Array
}
export interface TrustStore {
  loadLocal(): Promise<readonly LocalTrustRecord[]>
  saveLocal(records: readonly LocalTrustRecord[]): Promise<void>
}
export interface LocalTrust extends TrustProvider {
  trust(deviceId: DeviceId, publicKey?: Uint8Array): Promise<void>
  revoke(deviceId: DeviceId): Promise<void>
}
