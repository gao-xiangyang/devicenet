import { createLogger, errorCode } from '../../../src/internal/logger.js'
const log = createLogger('example:hub:client')
import { randomBytes } from 'node:crypto'
import type * as C from '../../../src/contracts/index.js'
import { DNError } from '../../../src/errors.js'
import {
  HUB_MAX_REGISTER_BYTES,
  HUB_PROTOCOL_VERSION,
  parseHubServerMessage,
  registerSigningInput,
  type HubRegisterMessage,
  type HubServerMessage,
} from './protocol.js'

export interface HubClientOptions {
  readonly url: string
  readonly name: string
  onDeliver(message: string): void
  onUndelivered?(to: string, negotiationId: string, reason: string): void
  onStateChange?(state: HubClientState): void
  readonly maxBackoffMs?: number
  readonly initialBackoffMs?: number
}

export type HubClientState = 'stopped' | 'connecting' | 'online' | 'offline' | 'rejected'

const DEFAULT_MAX_BACKOFF_MS = 30_000
const DEFAULT_INITIAL_BACKOFF_MS = 1_000
const MAX_BUFFERED_BYTES = 256 * 1024

export class HubClient implements C.DNDiscoveryProvider {
  readonly name = 'hub'
  private readonly options: HubClientOptions
  private socket: WebSocket | undefined
  private currentState: HubClientState = 'stopped'
  private context: C.DNDiscoveryContext | undefined
  private localIdentity: C.DNDeviceIdentity | undefined
  private localKey: C.DNIdentityKeyHolder | undefined
  private endpointDispose: C.Dispose | undefined
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined
  private registrationTimer: ReturnType<typeof setTimeout> | undefined
  private connectionTimer: ReturnType<typeof setTimeout> | undefined
  private pongTimer: ReturnType<typeof setTimeout> | undefined
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private backoffMs: number
  private generation = 0
  private readonly known = new Map<string, C.DNDeviceAdvertisement>()

  constructor(options: HubClientOptions) {
    if (!/^wss?:\/\/\S+$/.test(options.url)) throw new TypeError('Invalid hub URL')
    if (typeof options.name !== 'string' || options.name.trim().length === 0 || options.name.length > 128) throw new TypeError('Invalid device name')
    this.options = options
    this.backoffMs = options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS
  }

  get state(): HubClientState { return this.currentState }
  get deviceCount(): number { return this.known.size }

  /** Called by the WebRTC SignalingExchange adapter with DeviceNet's identity signer. */
  configure(localIdentity: C.DNDeviceIdentity, localKey: C.DNIdentityKeyHolder): void {
    if (this.localIdentity && this.localIdentity.id !== localIdentity.id) throw new DNError('IDENTITY_MISMATCH', 'Hub identity cannot change')
    if (this.localIdentity && !sameBytes(this.localIdentity.publicKey, localIdentity.publicKey)) throw new DNError('IDENTITY_MISMATCH', 'Hub public key cannot change')
    this.localIdentity ??= { id: localIdentity.id, publicKey: Uint8Array.from(localIdentity.publicKey) }
    this.localKey ??= localKey
    this.openIfReady()
  }

  start(context: C.DNDiscoveryContext): void {
    if (this.context) return
    if (context.signal.aborted) throw new DNError('CANCELLED', 'Hub discovery startup was cancelled')
    this.context = context
    this.endpointDispose = context.onLocalEndpointsChanged(() => this.refresh())
    context.signal.addEventListener('abort', () => { void this.stop() }, { once: true })
    this.openIfReady()
  }

  forward(to: string, message: string): boolean {
    if (!/^[0-9a-f]{64}$/.test(to) || Buffer.byteLength(message, 'utf8') > HUB_MAX_REGISTER_BYTES) return false
    const envelope = parseSignalingEnvelope(message)
    if (!envelope || envelope.to !== to || envelope.from !== this.localIdentity?.id || envelope.expiresAt <= Date.now()) return false
    return this.send({ type: 'forward', to, message })
  }

  /** Re-publish the current signed advertisement on the existing Hub session. */
  refresh(): void {
    if (this.currentState === 'online') void this.register().catch(() => this.socket?.close(1011, 'registration update failed'))
  }

  async stop(): Promise<void> {
    this.generation++
    this.setState('stopped')
    this.clearTimers()
    const socket = this.socket
    this.socket = undefined
    if (socket && socket.readyState !== WebSocket.CLOSED) {
      try { socket.close(1000, 'client stopped') } catch { /* socket is already closing */ }
    }
    await this.endpointDispose?.()
    this.endpointDispose = undefined
    this.clearKnown()
    this.context = undefined
    this.localIdentity = undefined
    this.localKey = undefined
  }

  private setState(state: HubClientState): void {
    log.info('hub.state state=%j', state)
    if (this.currentState === state) return
    this.currentState = state
    this.options.onStateChange?.(state)
  }

  private openIfReady(): void {
    if (!this.context || !this.localIdentity || !this.localKey) return
    if (this.socket || this.currentState === 'rejected' || this.currentState === 'stopped' && this.generation > 0) return
    this.open()
  }

  private open(): void {
    if (!this.context || !this.localIdentity || !this.localKey) return
    const generation = this.generation
    this.setState('connecting')

    let socket: WebSocket
    try {
      socket = new WebSocket(this.options.url)
    } catch {
      this.setState('offline')
      this.scheduleReconnect()
      return
    }
    this.socket = socket
    let settled = false
    const stale = (): boolean => generation !== this.generation || this.socket !== socket
    this.connectionTimer = setTimeout(() => {
      if (stale()) return
      try { socket.close(4008, 'connection timed out') } catch {
        socket.addEventListener('open', () => { try { socket.close(4008, 'connection timed out') } catch { /* already closed */ } }, { once: true })
      }
    }, 10_000)
    this.connectionTimer.unref()
    const settle = (): void => {
      if (settled) return
      settled = true
      if (stale()) return
      this.clearTimers()
      this.socket = undefined
      this.clearKnown()
      this.setState('offline')
      this.scheduleReconnect()
    }

    socket.addEventListener('open', () => {
      if (this.connectionTimer) clearTimeout(this.connectionTimer)
      this.connectionTimer = undefined
      if (stale()) { try { socket.close() } catch { /* stale connection */ }; return }
      void this.register().then(() => {
        if (stale()) return
        this.registrationTimer = setTimeout(() => socket.close(4008, 'registration timed out'), 10_000)
        this.registrationTimer.unref()
      }).catch(() => {
        try { socket.close(1011, 'registration failed') } catch { settle() }
      })
    })
    socket.addEventListener('message', (event: MessageEvent<string>) => {
      if (stale()) return
      const message = parseHubServerMessage(typeof event.data === 'string' ? event.data : '')
      if (!message) { socket.close(1002, 'invalid server message'); return }
      this.receive(message)
    })
    socket.addEventListener('close', settle)
    socket.addEventListener('error', () => {
      settle()
      if (socket.readyState === WebSocket.OPEN) {
        try { socket.close(1011, 'websocket error') } catch { /* already closed */ }
      } else if (socket.readyState === WebSocket.CONNECTING) {
        socket.addEventListener('open', () => { try { socket.close(1011, 'websocket connection failed') } catch { /* ignored */ } }, { once: true })
      }
    })
  }

  private send(message: unknown): boolean {
    const socket = this.socket
    if (this.currentState !== 'online' || !socket || socket.readyState !== WebSocket.OPEN) return false
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) return false
    try {
      socket.send(JSON.stringify(message))
      return true
    } catch {
      try { socket.close(1011, 'send failed') } catch { /* ignored */ }
      return false
    }
  }

  private async register(): Promise<void> {
    const context = this.context
    const identity = this.localIdentity
    const localKey = this.localKey
    const socket = this.socket
    if (!context || !identity || !localKey || !socket || socket.readyState !== WebSocket.OPEN) {
      throw new DNError('NOT_READY', 'Hub client is not ready to register')
    }

    const publicKey = Buffer.from(identity.publicKey).toString('base64url')
    const advertisement = {
      id: identity.id,
      publicKey,
      endpoints: context.getLocalEndpoints(),
      name: this.options.name,
    }
    const unsigned = {
      version: HUB_PROTOCOL_VERSION as typeof HUB_PROTOCOL_VERSION,
      id: identity.id,
      nonce: Buffer.from(randomBytes(18)).toString('base64url'),
      advertisement,
    }
    const signature = await localKey.sign(Buffer.from(registerSigningInput(unsigned), 'utf8'))
    const message: HubRegisterMessage = {
      type: 'register',
      ...unsigned,
      publicKey,
      signature: Buffer.from(signature).toString('base64url'),
    }
    const text = JSON.stringify(message)
    if (Buffer.byteLength(text, 'utf8') > HUB_MAX_REGISTER_BYTES) throw new DNError('RESOURCE_LIMIT', 'Hub registration is too large')
    if (socket !== this.socket || socket.readyState !== WebSocket.OPEN) throw new DNError('CONNECTION_LOST', 'Hub disconnected during registration')
    socket.send(text)
  }

  private receive(message: HubServerMessage): void {
    if (message.type !== 'pong') log.debug('hub.receive type=%s', message.type)
    switch (message.type) {
      case 'welcome':
        if (this.registrationTimer) clearTimeout(this.registrationTimer)
        this.registrationTimer = undefined
        this.backoffMs = this.options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS
        this.setState('online')
        this.startHeartbeat(message.heartbeatIntervalMs)
        this.replaceKnown(message.devices)
        return
      case 'device':
        this.known.set(message.device.id, message.device)
        this.context?.announce(message.device)
        return
      case 'gone':
        this.known.delete(message.id)
        this.context?.remove(message.id)
        return
      case 'deliver':
        try { this.options.onDeliver(message.message) } catch { /* consumer is isolated */ }
        return
      case 'undelivered':
        this.options.onUndelivered?.(message.to, message.negotiationId, message.reason)
        return
      case 'reject':
        this.generation++
        this.clearTimers()
        this.clearKnown()
        this.socket?.close(4003, message.reason)
        this.socket = undefined
        this.setState('rejected')
        return
      case 'pong':
        if (this.pongTimer) clearTimeout(this.pongTimer)
        this.pongTimer = undefined
        return
    }
  }

  private startHeartbeat(intervalMs: number): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = setInterval(() => {
      if (!this.send({ type: 'ping' })) {
        this.socket?.close(1011, 'heartbeat send failed')
        return
      }
      if (this.pongTimer) clearTimeout(this.pongTimer)
      this.pongTimer = setTimeout(() => this.socket?.close(4000, 'heartbeat timed out'), intervalMs * 2)
      this.pongTimer.unref()
    }, intervalMs)
    this.heartbeatTimer.unref()
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    if (this.registrationTimer) clearTimeout(this.registrationTimer)
    if (this.connectionTimer) clearTimeout(this.connectionTimer)
    if (this.pongTimer) clearTimeout(this.pongTimer)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.heartbeatTimer = undefined
    this.registrationTimer = undefined
    this.connectionTimer = undefined
    this.pongTimer = undefined
    this.reconnectTimer = undefined
  }

  private clearKnown(): void {
    for (const id of this.known.keys()) this.context?.remove(id)
    this.known.clear()
  }

  private scheduleReconnect(): void {
    log.debug('hub.reconnect.schedule')
    if (!this.context || this.currentState === 'rejected' || this.reconnectTimer) return
    const max = this.options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS
    const wait = Math.round(this.backoffMs * (0.8 + Math.random() * 0.4))
    this.backoffMs = Math.min(this.backoffMs * 2, max)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      if (this.currentState === 'offline') this.open()
    }, wait)
    this.reconnectTimer.unref()
  }

  private replaceKnown(devices: readonly C.DNDeviceAdvertisement[]): void {
    const next = new Map(devices.map((device) => [device.id, device] as const))
    for (const id of this.known.keys()) if (!next.has(id)) this.context?.remove(id)
    this.known.clear()
    for (const [id, device] of next) {
      this.known.set(id, device)
      this.context?.announce(device)
    }
  }
}

function parseSignalingEnvelope(text: string): {
  readonly from: string
  readonly to: string
  readonly expiresAt: number
} | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch { return undefined }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (record.version !== 1 || typeof record.from !== 'string' || typeof record.to !== 'string') return undefined
  if (typeof record.expiresAt !== 'number' || !Number.isSafeInteger(record.expiresAt)) return undefined
  if (record.type !== 'offer' && record.type !== 'answer' && record.type !== 'cancel') return undefined
  if (typeof record.negotiationId !== 'string' || record.negotiationId.length === 0 || record.negotiationId.length > 128) return undefined
  if (typeof record.signature !== 'string' || typeof record.publicKey !== 'string') return undefined
  return { from: record.from, to: record.to, expiresAt: record.expiresAt }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}
