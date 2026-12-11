import type { DeviceId, DeviceIdentity, Dispose, TrustContext, TrustDecision, TrustProvider } from '../../src/index.js'

export interface VerifiedGrant {
  deviceId: DeviceId
  publicKey: Uint8Array
  expiresAt: number
}

// Example of a mandatory policy for all peers in this runtime.
// The host supplies a verified authorization snapshot, not untrusted Discovery data.
export class PlatformTrustProvider implements TrustProvider {
  readonly name = 'platform-trust'
  private grants = new Map<DeviceId, VerifiedGrant>()
  private available = false
  private listeners = new Set<(deviceId?: DeviceId) => void>()

  replace(grants: readonly VerifiedGrant[]): void {
    const next = new Map<DeviceId, VerifiedGrant>()
    for (const g of grants) {
      if (!/^[0-9a-f]{64}$/.test(g.deviceId) || g.publicKey.length !== 32 || !Number.isFinite(g.expiresAt)) throw new Error('Invalid grant')
      if (next.has(g.deviceId)) throw new Error('Duplicate grant')
      next.set(g.deviceId, { ...g, publicKey: Uint8Array.from(g.publicKey) })
    }
    const previous = this.grants
    const wasAvailable = this.available
    this.grants = next
    this.available = true
    if (!wasAvailable) { this.notify(); return }
    for (const id of new Set([...previous.keys(), ...next.keys()])) {
      const a = previous.get(id), b = next.get(id)
      if (!a || !b || a.expiresAt !== b.expiresAt || !Buffer.from(a.publicKey).equals(Buffer.from(b.publicKey))) this.notify(id)
    }
  }
  invalidate(): void {
    this.available = false
    this.grants.clear()
    this.notify()
  }
  authorize(peer: DeviceIdentity, context: TrustContext): TrustDecision {
    if (context.signal.aborted || !this.available) return { kind: 'unknown' }
    const grant = this.grants.get(peer.id)
    if (!grant) return { kind: 'deny', reason: 'No platform grant' }
    if (grant.expiresAt <= Date.now()) return { kind: 'unknown' }
    if (!Buffer.from(peer.publicKey).equals(Buffer.from(grant.publicKey))) return { kind: 'deny', reason: 'Identity mismatch' }
    return { kind: 'allow', expiresAt: grant.expiresAt }
  }
  onChanged(listener: (deviceId?: DeviceId) => void): Dispose {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private notify(id?: DeviceId): void {
    for (const listener of this.listeners) { try { listener(id) } catch { /* isolate observers */ } }
  }
}
