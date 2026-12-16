import { createLogger, errorCode } from '../../../src/internal/logger.js'
const log = createLogger('example:hub:registry')
import { createHash, createPublicKey, verify } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type * as C from '../../../src/contracts/index.js'
import { DEFAULT_WEBSOCKET_LIMITS, acceptWebSocket, isWebSocketUpgrade, type WebSocketConnection, type WebSocketLimits } from './websocket.js'
import { HUB_MAX_FRAME_BYTES, parseHubClientMessage, type HubRegisterFrame, type HubWireAdvertisement } from './protocol.js'

const SPKI_PREFIX = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
const REGISTRATION_DEADLINE_MS = 10_000
const REGISTRATION_REPLAY_TTL_MS = 60_000

export interface HubRegistryOptions {
  readonly heartbeatIntervalMs?: number
  readonly idleTimeoutMs?: number
  readonly maxDevices?: number
  readonly maxPendingConnections?: number
  readonly limits?: WebSocketLimits
}
export interface HubRegistry {
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void
  readonly deviceIds: readonly C.DeviceId[]
  close(): void
}
interface Session { readonly id: C.DeviceId; advertisement: HubWireAdvertisement; readonly connection: WebSocketConnection; lastSeen: number }
interface ForwardEnvelope { readonly negotiationId: string }

export function createHubRegistry(options: HubRegistryOptions = {}): HubRegistry {
  log.info('registry.start')
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000
  const idleTimeoutMs = options.idleTimeoutMs ?? heartbeatIntervalMs * 4
  const maxDevices = options.maxDevices ?? 256
  const maxPendingConnections = options.maxPendingConnections ?? 64
  const limits = options.limits ?? DEFAULT_WEBSOCKET_LIMITS
  if (!Number.isSafeInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 1_000 || heartbeatIntervalMs > 60_000) throw new TypeError('heartbeatIntervalMs must be between 1000 and 60000')
  if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs <= heartbeatIntervalMs) throw new TypeError('idleTimeoutMs must exceed heartbeatIntervalMs')
  if (!Number.isSafeInteger(maxDevices) || maxDevices < 1) throw new TypeError('maxDevices must be positive')
  if (!Number.isSafeInteger(maxPendingConnections) || maxPendingConnections < 1) throw new TypeError('maxPendingConnections must be positive')

  const sessions = new Map<C.DeviceId, Session>()
  const byConnection = new Map<WebSocketConnection, Session>()
  const unidentified = new Map<WebSocketConnection, ReturnType<typeof setTimeout>>()
  const seenRegistrations = new Map<string, number>()

  const drop = (session: Session): void => {
    if (byConnection.get(session.connection) === session) byConnection.delete(session.connection)
    if (sessions.get(session.id) !== session) return
    sessions.delete(session.id)
    log.info('device.remove peer=%s', session.id)
    broadcast({ type: 'gone', id: session.id })
  }
  const broadcast = (message: unknown, except?: C.DeviceId): void => {
    const text = JSON.stringify(message)
    if (Buffer.byteLength(text, 'utf8') > HUB_MAX_FRAME_BYTES) return
    for (const session of [...sessions.values()]) {
      if (session.id === except) continue
      if (!session.connection.send(text)) {
        session.connection.close(1013, 'send queue is full')
        drop(session)
      }
    }
  }
  const endConnection = (connection: WebSocketConnection): void => {
    const timer = unidentified.get(connection)
    if (timer !== undefined) { clearTimeout(timer); unidentified.delete(connection) }
    const session = byConnection.get(connection)
    if (session) drop(session)
  }
  const sweep = (): void => {
    const now = Date.now()
    for (const session of [...sessions.values()]) if (now - session.lastSeen >= idleTimeoutMs) session.connection.close(4000, 'idle timeout')
    for (const [key, expiresAt] of seenRegistrations) if (expiresAt <= now) seenRegistrations.delete(key)
  }

  const handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (!isWebSocketUpgrade(request) || (request.url !== '/' && request.url !== '/ws')) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      return
    }
    if (unidentified.size >= maxPendingConnections) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
      return
    }
    const connection = acceptWebSocket(request, socket, head, limits)
    if (!connection) return
    const timer = setTimeout(() => { if (unidentified.has(connection)) connection.close(4008, 'registration required') }, REGISTRATION_DEADLINE_MS)
    timer.unref()
    unidentified.set(connection, timer)
    connection.onClose = () => endConnection(connection)
    connection.onMessage = (text) => { void handle(connection, text).catch(() => connection.close(1011, 'internal error')) }
  }

  const handle = async (connection: WebSocketConnection, text: string): Promise<void> => {
    if (Buffer.byteLength(text, 'utf8') > HUB_MAX_FRAME_BYTES) { connection.close(1009, 'frame too large'); return }
    const message = parseHubClientMessage(text)
    if (!message) { connection.close(1002, 'invalid message'); return }
    const session = byConnection.get(connection)
    if (message.type === 'register') { register(connection, message); return }
    if (!session) { connection.close(4008, 'registration required'); return }
    session.lastSeen = Date.now()
    if (message.type === 'ping') {
      if (!connection.send(JSON.stringify({ type: 'pong' }))) connection.close(1013, 'send queue is full')
      return
    }
    const envelope = parseForwardEnvelope(message.message, session.id, message.to)
    if (!envelope) { connection.close(1008, 'invalid signaling envelope'); return }
    const target = sessions.get(message.to)
    if (!target || target === session) {
      connection.send(JSON.stringify({ type: 'undelivered', to: message.to, negotiationId: envelope.negotiationId, reason: 'target device is offline' }))
      return
    }
    if (!target.connection.send(JSON.stringify({ type: 'deliver', message: message.message }))) {
      target.connection.close(1013, 'send queue is full')
      drop(target)
      connection.send(JSON.stringify({ type: 'undelivered', to: message.to, negotiationId: envelope.negotiationId, reason: 'target device is unavailable' }))
    }
  }

  const register = (connection: WebSocketConnection, message: HubRegisterFrame): void => {
    if (!verifyRegisterSignature(message)) { connection.close(4003, 'registration signature rejected'); return }
    const now = Date.now()
    for (const [key, expiresAt] of seenRegistrations) if (expiresAt <= now) seenRegistrations.delete(key)
    const replayKey = `${message.id}:${message.signature}`
    if (seenRegistrations.has(replayKey)) { connection.close(4003, 'registration replayed'); return }
    seenRegistrations.set(replayKey, now + REGISTRATION_REPLAY_TTL_MS)
    if (seenRegistrations.size > maxDevices * 8) {
      const oldest = seenRegistrations.keys().next().value as string | undefined
      if (oldest) seenRegistrations.delete(oldest)
    }

    const current = byConnection.get(connection)
    if (current) {
      if (current.id !== message.id) { connection.close(4003, 'device identity cannot change on a session'); return }
      current.advertisement = message.advertisement
      current.lastSeen = now
      broadcast({ type: 'device', device: current.advertisement }, current.id)
      return
    }

    const previous = sessions.get(message.id)
    if (!previous && sessions.size >= maxDevices) { connection.close(4004, 'registry full'); return }
    const session: Session = { id: message.id, advertisement: message.advertisement, connection, lastSeen: now }
    const timer = unidentified.get(connection)
    if (timer !== undefined) { clearTimeout(timer); unidentified.delete(connection) }
    sessions.set(message.id, session)
    log.info('device.register peer=%s', message.id)
    byConnection.set(connection, session)
    previous?.connection.close(4002, 'replaced by a newer connection')

    if (!connection.send(JSON.stringify({ type: 'welcome', heartbeatIntervalMs, devices: [] }))) {
      connection.close(1013, 'send queue is full')
      return
    }
    for (const existing of sessions.values()) {
      if (existing === session) continue
      if (!connection.send(JSON.stringify({ type: 'device', device: existing.advertisement }))) {
        connection.close(1013, 'device list is too large')
        return
      }
    }
    broadcast({ type: 'device', device: session.advertisement }, session.id)
  }

  const timer = setInterval(sweep, Math.max(250, Math.floor(idleTimeoutMs / 4)))
  timer.unref()
  return {
    handleUpgrade,
    get deviceIds() { return [...sessions.keys()] },
    close() {
      log.info('registry.stop')
      clearInterval(timer)
      for (const [connection, pendingTimer] of unidentified) {
        clearTimeout(pendingTimer)
        connection.close(1001, 'server shutting down')
      }
      unidentified.clear()
      for (const session of [...sessions.values()]) session.connection.close(1001, 'server shutting down')
      sessions.clear()
      byConnection.clear()
      seenRegistrations.clear()
    },
  }
}

export function verifyRegisterSignature(message: HubRegisterFrame): boolean {
  const publicKey = Buffer.from(message.publicKey, 'base64url')
  const signature = Buffer.from(message.signature, 'base64url')
  if (publicKey.length !== 32 || signature.length !== 64) return false
  if (createHash('sha256').update(publicKey).digest('hex') !== message.id) return false
  try {
    const key = createPublicKey({ key: Buffer.from([...SPKI_PREFIX, ...publicKey]), format: 'der', type: 'spki' })
    return verify(null, Buffer.from(message.signingInput, 'utf8'), key, signature)
  } catch { return false }
}
function parseForwardEnvelope(text: string, expectedFrom: string, expectedTo: string): ForwardEnvelope | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch { return undefined }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (record.version !== 1 || record.from !== expectedFrom || record.to !== expectedTo) return undefined
  if (typeof record.negotiationId !== 'string' || record.negotiationId.length === 0 || record.negotiationId.length > 128) return undefined
  if (record.type !== 'offer' && record.type !== 'answer' && record.type !== 'cancel') return undefined
  if (typeof record.expiresAt !== 'number' || !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= Date.now() || record.expiresAt > Date.now() + 24 * 60 * 60 * 1000) return undefined
  if (typeof record.publicKey !== 'string' || typeof record.signature !== 'string') return undefined
  return { negotiationId: record.negotiationId }
}
