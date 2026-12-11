import type { DeviceId, TransportType, NetworkErrorCode } from './common.js'

export interface DeviceIdentity {
  readonly id: DeviceId
  readonly publicKey: Uint8Array
}
export interface IdentityStore {
  load(): Promise<Uint8Array | undefined>
  save(serializedPrivateKey: Uint8Array): Promise<void>
}
/** Trusted Transport only. A minimal signer, not a universal crypto SDK. */
export interface IdentityKeyHolder {
  sign(data: Uint8Array): Promise<Uint8Array>
}
export interface DeviceEndpoint<T = unknown> {
  readonly transport: TransportType // not a local Provider instance name
  readonly address: T // opaque to Core; publishable, validated by matching Provider
  readonly expiresAt?: number
}
export interface PresenceHint {
  readonly status: 'online' | 'offline' | 'unknown'
  readonly expiresAt?: number
}
export interface DeviceAdvertisement {
  readonly id: DeviceId
  readonly name?: string
  readonly publicKey?: Uint8Array
  readonly endpoints: readonly DeviceEndpoint[]
  readonly expiresAt?: number
  readonly presence?: PresenceHint
}
export interface Device extends Omit<DeviceAdvertisement, 'presence' | 'expiresAt'> {
  readonly sources: readonly string[]
}
export interface DeviceState {
  readonly deviceId: DeviceId
  readonly discovery: {
    readonly sources: readonly string[]
    readonly firstSeen?: number
    readonly lastSeen?: number
  }
  /** Diagnostic summary of evaluated contexts, never an authorization token. */
  readonly trust: 'allowed' | 'denied' | 'unknown' | 'revoked'
  readonly trustExpiresAt?: number
  readonly connection: 'connecting' | 'connected' | 'disconnected' | 'failed'
  readonly lastError?: NetworkErrorCode
  readonly presence?: PresenceHint & { readonly source: string }
}
