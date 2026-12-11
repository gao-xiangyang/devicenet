/** Persist only manual entries, announce each on startup, withdraw exact source on stop. Never grant trust. */
import type * as C from '../../contracts/index.js'
import { NetworkError } from '../../errors.js'
import { validateDeviceAdvertisement } from '../../utilities/qr.js'

export class ManualDiscoveryProvider implements C.ManualDiscovery {
  private readonly store: C.ManualDeviceStore
  readonly name: string
  private readonly records = new Map<C.DeviceId, C.DeviceAdvertisement>()
  private context: C.DiscoveryContext | undefined
  private stopped = false
  constructor(store: C.ManualDeviceStore, name = 'manual') {
    this.store = store
    this.name = name
  }
  start(context: C.DiscoveryContext): void {
    if (this.context) return
    this.stopped = false
    const loaded = this.store.load().map((device) => validateDeviceAdvertisement(device))
    this.records.clear()
    for (const device of loaded) {
      this.records.set(device.id, cloneAdvertisement(device))
    }
    this.context = context
    for (const device of loaded) context.announce(cloneAdvertisement(device))
  }
  stop(): void {
    if (!this.context || this.stopped) return
    this.stopped = true
    for (const id of this.records.keys()) this.context.remove(id)
    this.context = undefined
  }
  add(device: C.DeviceAdvertisement): void {
    if (this.stopped) throw new NetworkError('PROVIDER_UNAVAILABLE', 'Manual discovery provider is stopped')
    const validated = validateDeviceAdvertisement(device)
    const previous = this.records.get(validated.id)
    const next = new Map(this.records)
    next.set(validated.id, cloneAdvertisement(validated))
    this.store.save([...next.values()].map(cloneAdvertisement))
    try {
      this.context?.announce(cloneAdvertisement(validated))
      this.records.clear()
      for (const [id, value] of next) this.records.set(id, value)
    } catch (error) {
      this.store.save([...this.records.values()].map(cloneAdvertisement))
      if (!previous) this.context?.remove(validated.id)
      throw error
    }
  }
  remove(id: C.DeviceId): void {
    if (!this.records.has(id)) return
    const next = new Map(this.records)
    next.delete(id)
    this.store.save([...next.values()].map(cloneAdvertisement))
    this.records.delete(id)
    this.context?.remove(id)
  }
}

function cloneAdvertisement(device: C.DeviceAdvertisement): C.DeviceAdvertisement {
  return {
    ...device,
    ...(device.publicKey ? { publicKey: Uint8Array.from(device.publicKey) } : {}),
    endpoints: device.endpoints.map((endpoint) => ({ ...endpoint })),
    ...(device.presence ? { presence: { ...device.presence } } : {}),
  }
}
