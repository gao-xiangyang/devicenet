import { createLogger, errorCode } from './logger.js'
const log = createLogger('core:protocol')
import type * as C from '../contracts/index.js'
import { DNError } from '../errors.js'
import type { ProtocolEntry } from './types.js'
import type { DNManagedChannel } from './channel.js'

export class DNProtocolRegistry {
  private readonly limits: C.DNNetworkLimits
  private readonly entries = new Map<C.ProtocolId, ProtocolEntry>()
  private readonly channels = new Map<ProtocolEntry, Set<DNManagedChannel>>()
  private generation = 0
  private stopped = false

  constructor(limits: C.DNNetworkLimits) { this.limits = limits }

  register(protocol: C.ProtocolId, handler: C.DNChannelHandler): C.Dispose {
    log.debug('protocol.register.request protocol=%j', protocol)
    this.assertProtocol(protocol)
    if (typeof handler !== 'function') throw new TypeError('Protocol handler must be a function')
    if (this.stopped) throw new DNError('NETWORK_STOPPED', 'Protocol registry is stopped')
    if (this.entries.has(protocol)) throw new DNError('PROTOCOL_DUPLICATE', `Protocol is already registered: ${protocol}`)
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

  attach(entry: ProtocolEntry, channel: DNManagedChannel): C.Dispose {
    if (!this.isCurrent(entry)) throw new DNError('PROTOCOL_UNSUPPORTED', `Protocol is no longer registered: ${entry.protocol}`)
    const owned = this.channels.get(entry)
    if (!owned) throw new DNError('PROTOCOL_UNSUPPORTED', `Protocol is no longer registered: ${entry.protocol}`)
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
  /** Start a tracked task, not a Promise that blocks remote openChannel until business finishes. */
  dispatch(entry: ProtocolEntry, channel: DNManagedChannel, context: C.DNChannelContext): void {
    if (!this.isCurrent(entry)) {
      channel.abort(new DNError('PROTOCOL_UNSUPPORTED', `Protocol is no longer registered: ${entry.protocol}`))
      return
    }
    void Promise.resolve().then(async () => {
      try {
        await entry.handler(channel, context)
      } catch (error) {
        log.error('protocol.handler.failed code=%s', errorCode(error))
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
    log.debug('protocol.unregister')
    if (!this.isCurrent(entry)) return
    this.entries.delete(entry.protocol)
    entry.controller.abort()
    const owned = this.channels.get(entry)
    this.channels.delete(entry)
    for (const channel of owned ?? []) channel.abort(new DNError('PROTOCOL_UNSUPPORTED', `Protocol unregistered: ${entry.protocol}`))
  }

  private assertProtocol(protocol: C.ProtocolId): void {
    if (typeof protocol !== 'string' || protocol.length === 0 || protocol.length > this.limits.maxProtocolLength) {
      throw new TypeError('Protocol id is empty or exceeds the configured limit')
    }
  }
}
