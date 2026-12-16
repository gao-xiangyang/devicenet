import { createLogger, errorCode } from './logger.js'
const log = createLogger('core:trust')
import type * as C from '../contracts/index.js'
import { DNError } from '../errors.js'
import type { Emit, TrustEntry, TrustScope, Authorization } from './types.js'
import type { DNDeviceDirectory } from './directory.js'
import type { DNProviderRegistry } from './providers.js'

export class DNTrustManager {
  private readonly registry: DNProviderRegistry
  private readonly directory: DNDeviceDirectory
  private readonly limits: C.DNNetworkLimits
  private readonly emit: Emit
  private revision = 0
  private readonly deviceRevisions = new Map<C.DeviceId, number>()
  private readonly summaries = new Map<C.DeviceId, Pick<C.DNDeviceState, 'trust' | 'trustExpiresAt'>>()
  private disposed = false
  constructor(registry: DNProviderRegistry, directory: DNDeviceDirectory, limits: C.DNNetworkLimits, emit: Emit) {
    this.registry = registry
    this.directory = directory
    this.limits = limits
    this.emit = emit
  }
  async authorize(peer: C.DNDeviceIdentity, scope: TrustScope, signal: AbortSignal): Promise<Authorization> {
    if (this.disposed) throw new DNError('NETWORK_STOPPED', 'Trust manager is disposed')
    if (signal.aborted) throw new DNError('CANCELLED', 'Trust evaluation was cancelled')
    if (this.registry.hasFailedTrustProvider()) throw new DNError('TRUST_DENIED', 'A configured trust policy failed to start')
    const revision = this.revision
    const deviceRevision = this.deviceRevisions.get(peer.id) ?? 0
    const entries = this.registry.getTrustProviders()
    log.debug('trust.evaluate peer=%s providers=%d', peer.id, entries.length)
    const decisions = await Promise.all(entries.map((entry) => this.evaluate(entry, peer, { ...scope, sourceIds: this.directory.getSources(peer.id), signal })))
    if (signal.aborted) throw new DNError('CANCELLED', 'Trust evaluation was cancelled')
    if (revision !== this.revision || deviceRevision !== (this.deviceRevisions.get(peer.id) ?? 0)) throw new DNError('TRUST_EXPIRED', 'Trust policy changed during evaluation')
    const now = Date.now()
    const applicable = decisions.filter((decision) => decision.kind !== 'not-applicable')
    const denied = applicable.find((decision) => decision.kind === 'deny')
    const unknown = applicable.find((decision) => decision.kind === 'unknown' || (decision.kind === 'allow' && decision.expiresAt !== undefined && decision.expiresAt <= now))
    const allows = applicable.filter((decision): decision is Extract<C.DNTrustDecision, { kind: 'allow' }> => decision.kind === 'allow' && (decision.expiresAt === undefined || decision.expiresAt > now))
    if (denied || unknown || allows.length === 0) {
      log.error('trust.denied peer=%s', peer.id)
      this.updateSummary(peer.id, { trust: denied ? 'denied' : 'unknown' })
      throw new DNError('TRUST_DENIED', denied?.reason ?? 'No current trust policy allows this device')
    }
    const expiresAt = allows.reduce<number | undefined>((earliest, decision) => {
      if (decision.expiresAt === undefined) return earliest
      return earliest === undefined ? decision.expiresAt : Math.min(earliest, decision.expiresAt)
    }, undefined)
    const summary: Pick<C.DNDeviceState, 'trust' | 'trustExpiresAt'> = { trust: 'allowed', ...(expiresAt === undefined ? {} : { trustExpiresAt: expiresAt }) }
    this.updateSummary(peer.id, summary)
    return { peer: { id: peer.id, publicKey: Uint8Array.from(peer.publicKey) }, scope: { ...scope }, revision, deviceRevision, ...(expiresAt === undefined ? {} : { expiresAt }) }
  }
  isCurrent(grant: Authorization, now = Date.now()): boolean {
    return !this.disposed
      && grant.revision === this.revision
      && grant.deviceRevision === (this.deviceRevisions.get(grant.peer.id) ?? 0)
      && (grant.expiresAt === undefined || grant.expiresAt > now)
  }
  assertCurrent(grant: Authorization): void {
    if (!this.isCurrent(grant)) throw new DNError('TRUST_EXPIRED', 'Trust authorization is no longer current')
  }
  invalidate(deviceId?: C.DeviceId): void {
    if (this.disposed) return
    if (deviceId === undefined) {
      this.revision += 1
      const ids = [...this.summaries.keys()]
      for (const id of ids) {
        this.updateSummary(id, { trust: 'unknown' })
      }
    } else {
      this.deviceRevisions.set(deviceId, (this.deviceRevisions.get(deviceId) ?? 0) + 1)
      this.updateSummary(deviceId, { trust: 'unknown' })
    }
  }
  getSummary(id: C.DeviceId): Pick<C.DNDeviceState, 'trust' | 'trustExpiresAt'> { return this.summaries.get(id) ?? { trust: 'unknown' } }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.revision += 1
    this.deviceRevisions.clear()
    this.summaries.clear()
  }
  /** Publish a trust event only when the externally visible summary changes. */
  private updateSummary(deviceId: C.DeviceId, summary: Pick<C.DNDeviceState, 'trust' | 'trustExpiresAt'>): void {
    const previous = this.summaries.get(deviceId)
    if (previous?.trust === summary.trust && previous?.trustExpiresAt === summary.trustExpiresAt) return
    this.summaries.set(deviceId, summary)
    log.info('trust.changed peer=%s state=%s', deviceId, summary.trust)
    this.emit({ type: 'trust-changed', deviceId })
  }
  private async evaluate(entry: TrustEntry, peer: C.DNDeviceIdentity, context: C.DNTrustContext): Promise<C.DNTrustDecision> {
    if (entry.state !== 'ready' || entry.signal.aborted) return { kind: 'unknown' }
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    context.signal.addEventListener('abort', onAbort, { once: true })
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      const decision = Promise.resolve(entry.provider.authorize(peer, { ...context, signal: controller.signal }))
      const expiry = new Promise<C.DNTrustDecision>((resolve) => {
        timeout = setTimeout(() => {
          controller.abort()
          log.error('trust.provider.timeout name=%j', entry.ref.name)
          resolve({ kind: 'unknown' })
        }, this.limits.trustTimeoutMs)
      })
      const onCancelled = () => resolveCancelled({ kind: 'unknown' })
      let resolveCancelled!: (decision: C.DNTrustDecision) => void
      const cancelled = new Promise<C.DNTrustDecision>((resolve) => { resolveCancelled = resolve })
      if (context.signal.aborted) resolveCancelled({ kind: 'unknown' })
      else context.signal.addEventListener('abort', onCancelled, { once: true })
      try { return await Promise.race([decision, expiry, cancelled]) }
      finally { context.signal.removeEventListener('abort', onCancelled) }
    } catch (error) {
      log.error('trust.provider.failed name=%j code=%s', entry.ref.name, errorCode(error))
      return { kind: 'unknown' }
    } finally {
      if (timeout) clearTimeout(timeout)
      context.signal.removeEventListener('abort', onAbort)
    }
  }
}
