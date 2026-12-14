import type { DeviceId, Dispose } from './common.js'
import type { DNDeviceIdentity, DNDeviceEndpoint, DNDeviceAdvertisement } from './device.js'

export interface DNDiscoveryContext {
  readonly signal: AbortSignal
  readonly localIdentity: DNDeviceIdentity
  getLocalEndpoints(): readonly DNDeviceEndpoint[]
  onLocalEndpointsChanged(listener: () => void): Dispose
  announce(device: DNDeviceAdvertisement): void
  remove(deviceId: DeviceId): void
}
export interface DNDiscoveryProvider {
  readonly name: string
  start(context: DNDiscoveryContext): void | Promise<void>
  stop(): void | Promise<void>
}

/** Sync by design to preserve addDevice/removeDevice's original void + immediate-throw semantics.
 *  For small local settings only, not bulk network directory records. */
export interface DNManualDeviceStore {
  load(): readonly DNDeviceAdvertisement[]
  save(records: readonly DNDeviceAdvertisement[]): void
}
export interface DNManualDiscovery extends DNDiscoveryProvider {
  add(device: DNDeviceAdvertisement): void
  remove(deviceId: DeviceId): void
}
