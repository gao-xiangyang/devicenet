import type * as C from '../contracts/index.js'
import { DNError } from '../errors.js'
import type { ManagedState, TransportEntry, Authorization, ChannelSlot } from './types.js'
import type { DNManagedChannel } from './channel.js'

export class DNManagedConnection {
  readonly admission: Promise<void>
  private resolveAdmission!: () => void
  private rejectAdmissionPromise!: (error: Error) => void
  private resolveClosed!: (reason: C.CloseInfo) => void
  private readonly limits: C.DNNetworkLimits
  private readonly controller = new AbortController()
  private readonly slots = new Map<string, ChannelSlot>()
  private readonly channels = new Map<string, DNManagedChannel>()
  private dedicatedConsumed = false
  private readonly reserveChannelBudget: () => () => void
  readonly id: string
  readonly entry: TransportEntry
  readonly carrier: C.DNTransportConnection
  readonly direction: C.Direction
  readonly peer: C.DNDeviceIdentity
  readonly binding: C.DNConnectionBinding
  private _state: ManagedState = 'pending'
  readonly signal: AbortSignal
  readonly closed: Promise<C.CloseInfo>
  private _authorization: Authorization | undefined
  private admissionSettled = false
  private closedSettled = false

  constructor(id: string, entry: TransportEntry, carrier: C.DNTransportConnection, direction: C.Direction, limits: C.DNNetworkLimits, reserveChannelBudget: () => () => void) {
    this.id = id
    this.entry = entry
    this.carrier = carrier
    this.direction = direction
    this.peer = { id: carrier.remoteIdentity.id, publicKey: Uint8Array.from(carrier.remoteIdentity.publicKey) }
    this.binding = { group: carrier.binding.group, usage: carrier.binding.usage }
    this.limits = limits
    this.reserveChannelBudget = reserveChannelBudget
    this.signal = this.controller.signal
    this.admission = new Promise<void>((resolve, reject) => {
      this.resolveAdmission = resolve
      this.rejectAdmissionPromise = reject
    })
    this.admission.catch(() => {})
    this.closed = new Promise<C.CloseInfo>((resolve) => { this.resolveClosed = resolve })
    void carrier.closed.then((reason) => this.finish(reason), () => this.finish({ kind: 'aborted', error: { code: 'CONNECTION_LOST', message: 'Transport connection closed unexpectedly' } }))
  }

  get state(): ManagedState { return this._state }
  get authorization(): Authorization | undefined { return this._authorization }
  setAuthorization(grant: Authorization): void {
    if (this._state === 'closed') throw new DNError('CONNECTION_LOST', 'Connection is closed')
    this._authorization = grant
  }
  markConnected(): void {
    if (this._state !== 'pending') return
    this._state = 'connected'
    if (!this.admissionSettled) {
      this.admissionSettled = true
      this.resolveAdmission()
    }
  }
  rejectAdmission(error: Error): void {
    if (this.admissionSettled) return
    this.admissionSettled = true
    this.rejectAdmissionPromise(error)
  }
  async waitForAdmission(options: C.DialOptions = {}): Promise<void> {
    if (this._state === 'connected') return
    if (this._state === 'closed') throw new DNError('CONNECTION_LOST', 'Connection is closed')
    if (options.signal?.aborted) throw new DNError('CANCELLED', 'Connection admission was cancelled')
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.admission,
        new Promise<void>((_, reject) => {
          if (options.signal) options.signal.addEventListener('abort', () => reject(new DNError('CANCELLED', 'Connection admission was cancelled')), { once: true })
          if (options.timeoutMs !== undefined) timer = setTimeout(() => reject(new DNError('CONNECT_TIMEOUT', 'Connection admission timed out')), options.timeoutMs)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  canReserve(direction: C.Direction): boolean {
    if (this._state !== 'connected' || !this._authorization) return false
    if (this.binding.usage === 'dedicated' && this.dedicatedConsumed) return false
    if (this.binding.usage === 'dedicated' && direction !== this.direction) return false
    if (this.binding.usage === 'shared' && !this.carrier.capabilities.multiplex && this.slots.size > 0) return false
    return this.slots.size < this.limits.maxChannelsPerConnection
  }
  reserve(direction: C.Direction): ChannelSlot {
    if (!this.canReserve(direction)) throw new DNError('RESOURCE_LIMIT', 'Connection cannot reserve another channel')
    const releaseBudget = this.reserveChannelBudget()
    const id = `${this.id}:${this.slots.size + 1}:${Math.random().toString(36).slice(2)}`
    let released = false
    const release = () => {
      if (released) return
      released = true
      this.slots.delete(id)
      releaseBudget()
    }
    const slot: ChannelSlot = { id, direction, signal: this.signal, release }
    this.slots.set(id, slot)
    if (this.binding.usage === 'dedicated') this.dedicatedConsumed = true
    return slot
  }
  attach(slot: ChannelSlot, channel: DNManagedChannel): void {
    if (this.slots.get(slot.id) !== slot) throw new DNError('CHANNEL_REJECTED', 'DNChannel slot is no longer owned')
    this.channels.set(channel.id, channel)
    void channel.closed.then(() => {
      this.channels.delete(channel.id)
      slot.release()
    }, () => {
      this.channels.delete(channel.id)
      slot.release()
    })
  }
  listChannels(): readonly C.DNChannelInfo[] { return [...this.channels.values()].map((channel) => channel.snapshot()) }
  snapshot(): C.DNConnectionInfo {
    return {
      id: this.id,
      deviceId: this.peer.id,
      transport: this.entry.ref.name,
      transportType: this.entry.provider.type,
      direction: this.direction,
      state: this._state === 'pending' ? 'pending' : this._state,
      usage: this._state === 'pending' ? 'pending' : this.binding.usage,
      group: this.binding.group,
      ...(this.carrier.path === undefined ? {} : { path: { ...this.carrier.path } }),
      ...(this._authorization?.expiresAt === undefined ? {} : { trustExpiresAt: this._authorization.expiresAt }),
    }
  }
  async close(): Promise<void> {
    if (this._state === 'closed') return
    this._state = 'closing'
    const closePromise = Promise.resolve().then(() => this.carrier.close())
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), this.limits.closeTimeoutMs) })
    const result = await Promise.race([closePromise.then(() => 'closed' as const, (error: unknown) => ({ error })), timeout])
    if (timer) clearTimeout(timer)
    if (result === 'timeout') {
      void closePromise.catch(() => {})
      this.abort(new DNError('CONNECT_TIMEOUT', 'Connection close timed out'))
      return
    }
    if (typeof result === 'object' && 'error' in result) {
      this.abort(result.error instanceof Error ? result.error : new Error(String(result.error)))
      return
    }
    if (this.state !== 'closed') this.finish({ kind: 'normal' })
  }
  abort(error?: Error): void {
    if (this._state === 'closed') return
    this.carrier.abort(error)
    this.finish({ kind: 'aborted', error: { code: 'CONNECTION_LOST', message: error?.message ?? 'Connection aborted' } })
  }
  finish(reason: C.CloseInfo): void {
    if (this.closedSettled) return
    this.closedSettled = true
    this._state = 'closed'
    if (!this.admissionSettled) {
      this.admissionSettled = true
      this.rejectAdmissionPromise(new DNError(reason.kind === 'aborted' ? reason.error.code : 'CONNECTION_LOST', reason.kind === 'aborted' ? reason.error.message : 'Connection closed before admission'))
    }
    for (const channel of [...this.channels.values()]) {
      channel.abort(new DNError(reason.kind === 'aborted' ? reason.error.code : 'CONNECTION_LOST', reason.kind === 'aborted' ? reason.error.message : 'Connection closed'))
    }
    this.controller.abort()
    for (const slot of [...this.slots.values()]) slot.release()
    this.channels.clear()
    this.slots.clear()
    this.resolveClosed(reason)
  }
}
