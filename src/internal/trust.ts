import type * as C from '../contracts/index.js'
import { NetworkError } from '../errors.js'
import type { Emit, TrustEntry, TrustScope, Authorization } from './types.js'
import type { DeviceDirectory } from './directory.js'
import type { ProviderRegistry } from './providers.js'

export class TrustManager {
  private readonly registry: ProviderRegistry
  private readonly directory: DeviceDirectory
  private readonly limits: C.NetworkLimits
  private readonly emit: Emit
  private revision = 0
  private readonly deviceRevisions = new Map<C.DeviceId, number>()
  private readonly summaries = new Map<C.DeviceId, Pick<C.DeviceState, 'trust' | 'trustExpiresAt'>>()
  private disposed = false
  constructor(registry: ProviderRegistry, directory: DeviceDirectory, limits: C.NetworkLimits, emit: Emit) {
    this.registry = registry
    this.directory = directory
    this.limits = limits
    this.emit = emit
  }
  async authorize(peer: C.DeviceIdentity, scope: TrustScope, signal: AbortSignal): Promise<Authorization> {
    if (this.disposed) throw new NetworkError('NETWORK_STOPPED', 'Trust manager is disposed')
    if (signal.aborted) throw new NetworkError('CANCELLED', 'Trust evaluation was cancelled')
    if (this.registry.hasFailedTrustProvider()) throw new NetworkError('TRUST_DENIED', 'A configured trust policy failed to start')
    const revision = this.revision
    const deviceRevision = this.deviceRevisions.get(peer.id) ?? 0
    const entries = this.registry.getTrustProviders()
    const decisions = await Promise.all(entries.map((entry) => this.evaluate(entry, peer, { ...scope, sourceIds: this.directory.getSources(peer.id), signal })))
    if (signal.aborted) throw new NetworkError('CANCELLED', 'Trust evaluation was cancelled')
    if (revision !== this.revision || deviceRevision !== (this.deviceRevisions.get(peer.id) ?? 0)) throw new NetworkError('TRUST_EXPIRED', 'Trust policy changed during evaluation')
    const now = Date.now()
    const applicable = decisions.filter((decision) => decision.kind !== 'not-applicable')
    const denied = applicable.find((decision) => decision.kind === 'deny')
    const unknown = applicable.find((decision) => decision.kind === 'unknown' || (decision.kind === 'allow' && decision.expiresAt !== undefined && decision.expiresAt <= now))
    const allows = applicable.filter((decision): decision is Extract<C.TrustDecision, { kind: 'allow' }> => decision.kind === 'allow' && (decision.expiresAt === undefined || decision.expiresAt > now))
    if (denied || unknown || allows.length === 0) {
      this.updateSummary(peer.id, { trust: denied ? 'denied' : 'unknown' })
      throw new NetworkError('TRUST_DENIED', denied?.reason ?? 'No current trust policy allows this device')
    }
    const expiresAt = allows.reduce<number | undefined>((earliest, decision) => {
      if (decision.expiresAt === undefined) return earliest
      return earliest === undefined ? decision.expiresAt : Math.min(earliest, decision.expiresAt)
    }, undefined)
    const summary: Pick<C.DeviceState, 'trust' | 'trustExpiresAt'> = { trust: 'allowed', ...(expiresAt === undefined ? {} : { trustExpiresAt: expiresAt }) }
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
    if (!this.isCurrent(grant)) throw new NetworkError('TRUST_EXPIRED', 'Trust authorization is no longer current')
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
  getSummary(id: C.DeviceId): Pick<C.DeviceState, 'trust' | 'trustExpiresAt'> { return this.summaries.get(id) ?? { trust: 'unknown' } }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.revision += 1
    this.deviceRevisions.clear()
    this.summaries.clear()
  }
  /** Publish a trust event only when the externally visible summary changes. */
  private updateSummary(deviceId: C.DeviceId, summary: Pick<C.DeviceState, 'trust' | 'trustExpiresAt'>): void {
    const previous = this.summaries.get(deviceId)
    if (previous?.trust === summary.trust && previous?.trustExpiresAt === summary.trustExpiresAt) return
    this.summaries.set(deviceId, summary)
    this.emit({ type: 'trust-changed', deviceId })
  }
  private async evaluate(entry: TrustEntry, peer: C.DeviceIdentity, context: C.TrustContext): Promise<C.TrustDecision> {
    if (entry.state !== 'ready' || entry.signal.aborted) return { kind: 'unknown' }
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    context.signal.addEventListener('abort', onAbort, { once: true })
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      const decision = Promise.resolve(entry.provider.authorize(peer, { ...context, signal: controller.signal }))
      const expiry = new Promise<C.TrustDecision>((resolve) => {
        timeout = setTimeout(() => {
          controller.abort()
          resolve({ kind: 'unknown' })
        }, this.limits.trustTimeoutMs)
      })
      const onCancelled = () => resolveCancelled({ kind: 'unknown' })
      let resolveCancelled!: (decision: C.TrustDecision) => void
      const cancelled = new Promise<C.TrustDecision>((resolve) => { resolveCancelled = resolve })
      if (context.signal.aborted) resolveCancelled({ kind: 'unknown' })
      else context.signal.addEventListener('abort', onCancelled, { once: true })
      try { return await Promise.race([decision, expiry, cancelled]) }
      finally { context.signal.removeEventListener('abort', onCancelled) }
    } catch {
      return { kind: 'unknown' }
    } finally {
      if (timeout) clearTimeout(timeout)
      context.signal.removeEventListener('abort', onAbort)
    }
  }
}
