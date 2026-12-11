import type { DeviceId, Dispose } from './common.js'
import type { DeviceIdentity, DeviceEndpoint, DeviceAdvertisement } from './device.js'

export interface DiscoveryContext {
  readonly signal: AbortSignal
  readonly localIdentity: DeviceIdentity
  getLocalEndpoints(): readonly DeviceEndpoint[]
  onLocalEndpointsChanged(listener: () => void): Dispose
  announce(device: DeviceAdvertisement): void
  remove(deviceId: DeviceId): void
}
export interface DiscoveryProvider {
  readonly name: string
  start(context: DiscoveryContext): void | Promise<void>
  stop(): void | Promise<void>
}

/** Sync by design to preserve addDevice/removeDevice's original void + immediate-throw semantics.
 *  For small local settings only, not bulk network directory records. */
export interface ManualDeviceStore {
  load(): readonly DeviceAdvertisement[]
  save(records: readonly DeviceAdvertisement[]): void
}
export interface ManualDiscovery extends DiscoveryProvider {
  add(device: DeviceAdvertisement): void
  remove(deviceId: DeviceId): void
}
