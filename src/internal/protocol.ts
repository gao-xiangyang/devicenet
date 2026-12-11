import type * as C from '../contracts/index.js'
import { NetworkError } from '../errors.js'
import type { ProtocolEntry } from './types.js'
import type { DuplexChannel } from './channel.js'

export class ProtocolRegistry {
  private readonly limits: C.NetworkLimits
  private readonly entries = new Map<C.ProtocolId, ProtocolEntry>()
  private readonly channels = new Map<ProtocolEntry, Set<DuplexChannel>>()
  private generation = 0
  private stopped = false

  constructor(limits: C.NetworkLimits) { this.limits = limits }

  register(protocol: C.ProtocolId, handler: C.ChannelHandler): C.Dispose {
    this.assertProtocol(protocol)
    if (typeof handler !== 'function') throw new TypeError('Protocol handler must be a function')
    if (this.stopped) throw new NetworkError('NETWORK_STOPPED', 'Protocol registry is stopped')
    if (this.entries.has(protocol)) throw new NetworkError('PROTOCOL_DUPLICATE', `Protocol is already registered: ${protocol}`)
    const controller = new AbortController()
    const entry: ProtocolEntry = { protocol, generation: ++this.generation, handler, signal: controller.signal, controller }
    this.entries.set(protocol, entry)
    this.channels.set(entry, new Set())
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      void this.unregister(entry)
    }
  }

  lookup(protocol: C.ProtocolId): ProtocolEntry | undefined { return this.entries.get(protocol) }
  isCurrent(entry: ProtocolEntry): boolean { return this.entries.get(entry.protocol) === entry && !entry.signal.aborted }

  attach(entry: ProtocolEntry, channel: DuplexChannel): C.Dispose {
    if (!this.isCurrent(entry)) throw new NetworkError('PROTOCOL_UNSUPPORTED', `Protocol is no longer registered: ${entry.protocol}`)
    const owned = this.channels.get(entry)
    if (!owned) throw new NetworkError('PROTOCOL_UNSUPPORTED', `Protocol is no longer registered: ${entry.protocol}`)
    owned.add(channel)
    let disposed = false
    const release = () => {
      if (disposed) return
      disposed = true
      owned.delete(channel)
    }
    void channel.closed.then(release, release)
    return release
  }
  /** Start a tracked task, not a Promise that blocks remote openStream until business finishes. */
  dispatch(entry: ProtocolEntry, channel: DuplexChannel, context: C.ChannelContext): void {
    if (!this.isCurrent(entry)) {
      channel.abort(new NetworkError('PROTOCOL_UNSUPPORTED', `Protocol is no longer registered: ${entry.protocol}`))
      return
    }
    void Promise.resolve().then(async () => {
      try {
        await entry.handler(channel, context)
      } catch (error) {
        channel.abort(error instanceof Error ? error : new Error(String(error)))
      } finally {
        await channel.close().catch(() => {})
      }
    })
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    const entries = [...this.entries.values()]
    await Promise.all(entries.map((entry) => this.unregister(entry)))
  }

  private async unregister(entry: ProtocolEntry): Promise<void> {
    if (!this.isCurrent(entry)) return
    this.entries.delete(entry.protocol)
    entry.controller.abort()
    const owned = this.channels.get(entry)
    this.channels.delete(entry)
    for (const channel of owned ?? []) channel.abort(new NetworkError('PROTOCOL_UNSUPPORTED', `Protocol unregistered: ${entry.protocol}`))
  }

  private assertProtocol(protocol: C.ProtocolId): void {
    if (typeof protocol !== 'string' || protocol.length === 0 || protocol.length > this.limits.maxProtocolLength) {
      throw new TypeError('Protocol id is empty or exceeds the configured limit')
    }
  }
}
