import type { DeviceId, TransportType, DNErrorCode } from './common.js'

export interface DNDeviceIdentity {
  readonly id: DeviceId
  readonly publicKey: Uint8Array
}
export interface DNIdentityStore {
  load(): Promise<Uint8Array | undefined>
  save(serializedPrivateKey: Uint8Array): Promise<void>
}
/** Trusted Transport only. A minimal signer, not a universal crypto SDK. */
export interface DNIdentityKeyHolder {
  sign(data: Uint8Array): Promise<Uint8Array>
}
export interface DNDeviceEndpoint<T = unknown> {
  readonly transport: TransportType // not a local Provider instance name
  readonly address: T // opaque to Core; publishable, validated by matching Provider
  readonly expiresAt?: number
}
export interface PresenceHint {
  readonly status: 'online' | 'offline' | 'unknown'
  readonly expiresAt?: number
}
export interface DNDeviceAdvertisement {
  readonly id: DeviceId
  readonly name?: string
  readonly publicKey?: Uint8Array
  readonly endpoints: readonly DNDeviceEndpoint[]
  readonly expiresAt?: number
  readonly presence?: PresenceHint
}
export interface DNDevice extends Omit<DNDeviceAdvertisement, 'presence' | 'expiresAt'> {
  readonly sources: readonly string[]
}
export interface DNDeviceState {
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
  readonly lastError?: DNErrorCode
  readonly presence?: PresenceHint & { readonly source: string }
}
