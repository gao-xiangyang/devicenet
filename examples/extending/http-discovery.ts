import { setTimeout as delay } from 'node:timers/promises'
import type { DeviceAdvertisement, DiscoveryContext, DiscoveryProvider } from '../../src/index.js'
import { validateDeviceAdvertisement } from '../../src/utilities/index.js'

interface Options {
  baseUrl: string
  token: string
  name: string
  deviceName?: string
}

// The directory is supplied by the host. PUT devices/{id}, GET devices (complete snapshot).
// This example is discovery only; it grants no Trust.
export class HttpDiscoveryProvider implements DiscoveryProvider {
  readonly name: string
  private readonly base: URL
  private readonly known = new Set<string>()
  private controller?: AbortController
  private task?: Promise<void>
  private context?: DiscoveryContext
  constructor(private readonly options: Options) {
    this.name = options.name
    this.base = new URL(options.baseUrl.endsWith('/') ? options.baseUrl : options.baseUrl + '/')
    if (this.base.protocol !== 'https:') throw new Error('Use an authenticated HTTPS directory')
  }
  start(context: DiscoveryContext): void {
    if (this.task) throw new Error('Already running')
    this.context = context
    this.controller = new AbortController()
    const signal = AbortSignal.any([context.signal, this.controller.signal])
    this.task = this.run(context, signal)
  }
  async stop(): Promise<void> {
    this.controller?.abort()
    await this.task
    for (const id of this.known) this.context?.remove(id)
    this.known.clear()
    this.context = undefined
    this.task = undefined
    this.controller = undefined
  }
  private async run(context: DiscoveryContext, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        // A bounded request deadline is separate from the Provider lifecycle.
        const headers = { Authorization: `Bearer ${this.options.token}`, 'Content-Type': 'application/json' }
        const local = context.localIdentity
        const put = await fetch(new URL(`devices/${local.id}`, this.base), {
          method: 'PUT', headers, signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
          body: JSON.stringify({ id: local.id, name: this.options.deviceName,
            publicKey: Buffer.from(local.publicKey).toString('base64'), endpoints: context.getLocalEndpoints() }),
        })
        await put.body?.cancel()
        if (!put.ok) throw new Error(`Directory update failed (${put.status})`)
        const response = await fetch(new URL('devices', this.base), {
          headers, signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
        })
        if (!response.ok) { await response.body?.cancel(); throw new Error(`Directory fetch failed (${response.status})`) }
        const records = await readBoundedJson(response)
        if (!Array.isArray(records) || records.length > 1024) throw new Error('Invalid complete directory snapshot')
        const next = new Map<string, DeviceAdvertisement>()
        for (const record of records) {
          if (!record || typeof record.publicKey !== 'string' || !Number.isFinite(record.expiresAt)) throw new Error('Invalid directory record')
          const device = validateDeviceAdvertisement({ ...record, publicKey: Buffer.from(record.publicKey, 'base64') })
          if (device.id === local.id || device.expiresAt! <= Date.now()) continue
          if (next.has(device.id)) throw new Error('Duplicate device in snapshot')
          next.set(device.id, device)
        }
        if (signal.aborted) break
        for (const [id, device] of next) { context.announce(device); this.known.add(id) }
        for (const id of this.known) if (!next.has(id)) { context.remove(id); this.known.delete(id) }
      } catch (error) {
        // Keep previous records until expiry. Do not log token, response body or credentials.
        if (!signal.aborted) console.warn('Directory synchronization failed; retrying')
      }
      await delay(5_000, undefined, { signal }).catch(() => {})
    }
  }
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing response')
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > 1024 * 1024) throw new Error('Directory response too large')
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
