import { createLogger, errorCode } from '../../src/internal/logger.js'
const log = createLogger('example:explorer:http')
import { createReadStream, readFileSync } from 'node:fs'
import { mkdir, open, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import type * as C from '../../src/index.js'
import { encodeDeviceQr } from '../../src/utilities/qr.js'
import { encodeFileHeader, MAX_FILE_BYTES, type FileTransferResult } from './protocols/file.js'
import { encodeMessage, newMessageId, toMessageId } from './protocols/message.js'
import { FILE_PROTOCOL, MESSAGE_PROTOCOL, type ExplorerEvent, type ExplorerRuntime } from './runtime.js'

const JSON_LIMIT = 1024 * 1024
const MAX_CHAT_MESSAGE_BYTES = 64 * 1024
const MAX_FILE_RECORDS = 100
const RECEIPT_TTL_MS = 10 * 60 * 1000
const DESCRIPTION_TTL_MS = 24 * 60 * 60 * 1000
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public')

export interface ExplorerServerOptions {
  readonly host: string
  readonly port: number
  readonly stateDir: string
}

interface Session {
  readonly stateDir: string
  readonly files: Map<string, FileTransferResult>
  readonly sent: Map<string, number>
}

type Route = (explorer: ExplorerRuntime, body: Record<string, unknown>, session: Session, request: IncomingMessage) => Promise<unknown> | unknown

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function startExplorerServer(
  explorer: ExplorerRuntime,
  options: ExplorerServerOptions,
): Promise<{ port: number; close(): Promise<void> }> {
  if (!isLoopbackHost(options.host)) {
    throw new Error('The Explorer control panel must bind to localhost. Use SSH port forwarding for remote access.')
  }

  const session: Session = { stateDir: options.stateDir, files: new Map(), sent: new Map() }
  explorer.onFile((result) => {
    session.files.set(result.id, result)
    while (session.files.size > MAX_FILE_RECORDS) {
      const oldest = session.files.keys().next().value as string | undefined
      if (!oldest) break
      session.files.delete(oldest)
    }
  })

  const server = createServer((request, response) => {
    void handle(explorer, request, response, session).catch((error) => {
      const status = error instanceof HttpError ? error.status : 500
      if (status >= 500) log.error('request.failed status=%d code=%s', status, errorCode(error))
      if (!response.headersSent) sendJson(response, { error: messageOf(error) }, status)
      else response.destroy()
    })
  })

  return new Promise((resolve, reject) => {
    const onError = (error: Error) => reject(error)
    server.once('error', onError)
    server.listen(options.port, options.host, () => {
      server.removeListener('error', onError)
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : options.port
      resolve({
        port,
        close: () => new Promise<void>((done, fail) => {
          server.close((error) => error ? fail(error) : done())
          server.closeIdleConnections()
        }),
      })
    })
  })
}

async function handle(
  explorer: ExplorerRuntime,
  request: IncomingMessage,
  response: ServerResponse,
  session: Session,
): Promise<void> {
  assertLocalRequest(request)
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')

  if (request.method === 'GET') {
    if (url.pathname === '/') return sendFile(response, 'index.html', 'text/html; charset=utf-8')
    if (url.pathname === '/app.js') return sendFile(response, 'app.js', 'text/javascript; charset=utf-8')
    if (url.pathname === '/app.css') return sendFile(response, 'app.css', 'text/css; charset=utf-8')
    if (url.pathname === '/api/state') return sendJson(response, state(explorer, session))
    if (url.pathname === '/api/description') return sendJson(response, description(explorer))
    if (url.pathname.startsWith('/api/files/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/files/'.length))
      const item = session.files.get(id)
      if (!item) throw new HttpError(404, 'File not found')
      const stream = createReadStream(item.path)
      response.writeHead(200, {
        ...securityHeaders(),
        'content-type': 'application/octet-stream',
        'content-length': String(item.bytes),
        'content-disposition': contentDisposition(item.name),
      })
      stream.on('error', () => response.destroy())
      stream.pipe(response)
      return
    }
    throw new HttpError(404, 'Not found')
  }

  if (request.method !== 'POST') throw new HttpError(404, 'Not found')
  const route: Route | undefined = ROUTES[url.pathname.slice(1)]
  if (!route) throw new HttpError(404, 'Not found')
  const body = url.pathname === '/api/files/send' ? {} : await readJson(request)
  const result = await route(explorer, body, session, request)
  sendJson(response, result)
}

const ROUTES: Record<string, Route> = {
  async 'api/peers/add'(explorer, body) {
    if (typeof body.text !== 'string') throw new HttpError(400, 'Missing device description')
    return explorer.addPeer(body.text)
  },

  'api/peers/remove'(explorer, body) {
    explorer.removePeer(requireDeviceId(body))
    return { ok: true }
  },

  async 'api/peers/trust'(explorer, body) {
    const deviceId = requireDeviceId(body)
    const device = explorer.runtime.getDevice(deviceId)
    if (!device?.publicKey) throw new HttpError(404, 'Device identity is unavailable')
    await explorer.runtime.trust(deviceId, device.publicKey)
    return { ok: true }
  },

  async 'api/peers/revoke'(explorer, body) {
    await explorer.runtime.revokeTrust(requireDeviceId(body))
    return { ok: true }
  },

  async 'api/connect'(explorer, body) {
    const deviceId = requireDeviceId(body)
    assertTrusted(explorer, deviceId)
    return publicConnection(await explorer.runtime.connect(deviceId, connectOptions(body)))
  },

  async 'api/disconnect'(explorer, body) {
    await explorer.runtime.disconnect(requireDeviceId(body))
    return { ok: true }
  },

  async 'api/signaling/import'(explorer, body) {
    if (typeof body.text !== 'string' || body.text.trim().length === 0) throw new HttpError(400, 'Missing signaling message')
    if (Buffer.byteLength(body.text, 'utf8') > 64 * 1024) throw new HttpError(413, 'Signaling message is too large')
    await explorer.importSignaling(body.text)
    return { ok: true }
  },

  async 'api/chat/open'(explorer, body) {
    const deviceId = requireDeviceId(body)
    assertTrusted(explorer, deviceId)
    const channel = await explorer.openChat(deviceId, channelOptions(body))
    return publicChannel(channel)
  },

  async 'api/chat/send'(explorer, body, session) {
    const channel = requireChannel(explorer, body)
    if (typeof body.text !== 'string' || body.text.trim().length === 0) throw new HttpError(400, 'Message cannot be empty')
    if (Buffer.byteLength(body.text, 'utf8') > MAX_CHAT_MESSAGE_BYTES) throw new HttpError(413, 'Message is too large')
    const id = newMessageId()
    const messageId = toMessageId(id)
    await channel.write(encodeMessage(id, body.text))
    session.sent.set(messageId, Date.now())
    explorer.record({
      type: 'message',
      id: messageId,
      channelId: channel.id,
      deviceId: channel.deviceId,
      direction: 'sent',
      at: Date.now(),
      text: body.text,
    })
    return { id: messageId }
  },

  async 'api/chat/close'(explorer, body) {
    await requireChannel(explorer, body).close()
    return { ok: true }
  },

  async 'api/files/send'(explorer, _body, session, request) {
    const deviceId = requireHeaderDeviceId(request)
    assertTrusted(explorer, deviceId)

    const name = decodeFileName(request.headers['x-file-name'])
    const declaredSize = parseFileSize(request.headers['x-file-size'])
    const contentLength = parseFileSize(request.headers['content-length'])
    if (declaredSize !== undefined && contentLength !== undefined && declaredSize !== contentLength) {
      throw new HttpError(400, 'File size headers do not match')
    }
    const size = declaredSize ?? contentLength
    if (size !== undefined && size > MAX_FILE_BYTES) throw new HttpError(413, 'File exceeds the example transfer limit')

    const channel = await explorer.runtime.openChannel(deviceId, FILE_PROTOCOL, fileChannelOptions(request))
    const id = randomUUID()
    const sentDir = path.join(session.stateDir, 'sent')
    let file: Awaited<ReturnType<typeof open>> | undefined
    let destination = ''
    const hash = createHash('sha256')
    let bytes = 0
    let complete = false

    try {
      await mkdir(sentDir, { recursive: true })
      destination = path.join(sentDir, `${id}-${safeFileName(name)}`)
      file = await open(destination, 'wx')
      await channel.write(encodeFileHeader(name, size))

      for await (const chunk of request) {
        if (request.aborted) throw new HttpError(400, 'Upload was cancelled')
        const data = Uint8Array.from(Buffer.from(chunk))
        bytes += data.byteLength
        if (bytes > MAX_FILE_BYTES || (size !== undefined && bytes > size)) throw new HttpError(413, 'File exceeds the declared size')
        hash.update(data)
        await file.writeFile(data)
        await channel.write(data)
      }

      if (size !== undefined && bytes !== size) throw new HttpError(400, 'Uploaded file size does not match')
      await channel.closeWrite()
      complete = true
    } catch (error) {
      channel.abort(error instanceof Error ? error : new Error(String(error)))
      throw error
    } finally {
      await file?.close().catch(() => {})
      if (!complete && destination) await rm(destination, { force: true }).catch(() => {})
      if (complete) await channel.close().catch(() => {})
    }

    const result: FileTransferResult = {
      type: 'file',
      id,
      name,
      bytes,
      sha256: hash.digest('hex'),
      direction: 'sent',
      deviceId,
      channelId: channel.id,
      ...(channel.connectionId === undefined ? {} : { connectionId: channel.connectionId }),
      path: destination,
      at: Date.now(),
    }
    session.files.set(id, result)
    while (session.files.size > MAX_FILE_RECORDS) {
      const oldest = session.files.keys().next().value as string | undefined
      if (!oldest) break
      session.files.delete(oldest)
    }
    explorer.record(result)
    return publicFile(result)
  },
}

function description(explorer: ExplorerRuntime): unknown {
  const identity = explorer.runtime.localIdentity
  const endpoints = explorer.runtime.getLocalEndpoints()
  const expiresAt = Date.now() + DESCRIPTION_TTL_MS
  const publicKey = Buffer.from(identity.publicKey).toString('base64url')
  return {
    id: identity.id,
    name: explorer.name,
    publicKey,
    endpoints,
    expiresAt,
    encoded: encodeDeviceQr(identity, endpoints, expiresAt),
    json: JSON.stringify({ id: identity.id, name: explorer.name, publicKey, endpoints, expiresAt }, null, 2),
  }
}

function state(explorer: ExplorerRuntime, session: Session): unknown {
  const runtime = explorer.runtime
  const now = Date.now()
  for (const [id, at] of session.sent) if (now - at > RECEIPT_TTL_MS) session.sent.delete(id)

  const devices = runtime.listDevices().map((device) => {
    const info = runtime.getDeviceState(device.id)
    return {
      id: device.id,
      name: device.name ?? null,
      publicKey: device.publicKey === undefined ? null : Buffer.from(device.publicKey).toString('base64url'),
      endpoints: device.endpoints,
      sources: device.sources,
      trusted: device.publicKey !== undefined && explorer.isLocallyTrusted(device.id, device.publicKey),
      trust: info.trust,
      connection: info.connection,
      lastError: info.lastError ?? null,
    }
  })
  const acknowledged = new Set(explorer.records.flatMap(({ event }) => event.type === 'receipt' ? [event.messageId] : []))

  return {
    me: {
      id: runtime.localIdentity.id,
      name: explorer.name,
      endpoints: runtime.getLocalEndpoints(),
      discovery: explorer.discovery,
      hub: explorer.hubState === undefined ? null : { state: explorer.hubState, deviceCount: explorer.hubDeviceCount },
    },
    devices,
    connections: runtime.getConnections().map(publicConnection),
    channels: runtime.getChannels().map(publicChannel),
    files: [...session.files.values()].map(publicFile),
    events: explorer.records.slice(-200).map(({ seq, at, event }) => ({ seq, at, event: publicEvent(event) })),
    awaitingReceipt: [...session.sent.keys()].filter((id) => !acknowledged.has(id)),
    signaling: explorer.signalingOutbox.filter((item) => item.expiresAt > now),
  }
}

function assertTrusted(explorer: ExplorerRuntime, deviceId: C.DeviceId): void {
  const device = explorer.runtime.getDevice(deviceId)
  if (!device?.publicKey || !explorer.isLocallyTrusted(deviceId, device.publicKey)) {
    throw new HttpError(403, 'Trust this device before opening a connection or channel')
  }
}

function publicConnection(connection: C.DNConnectionInfo): unknown { return { ...connection } }

function publicChannel(channel: C.DNChannelInfo | C.DNChannel): unknown {
  return {
    id: channel.id,
    deviceId: channel.deviceId,
    protocol: channel.protocol,
    group: channel.group,
    ...(channel.connectionId === undefined ? {} : { connectionId: channel.connectionId }),
    state: channel.state,
    ...('direction' in channel ? { direction: channel.direction } : {}),
  }
}

function publicFile(file: FileTransferResult): unknown {
  const { path: _path, ...rest } = file
  return rest
}

function publicEvent(event: ExplorerEvent): unknown {
  return event.type === 'file' ? publicFile(event) : event
}

function requireChannel(explorer: ExplorerRuntime, body: Record<string, unknown>): C.DNChannel {
  const channel = typeof body.channelId === 'string' ? explorer.chatChannels.get(body.channelId) : undefined
  if (!channel) throw new HttpError(404, 'Channel does not exist or is closed')
  return channel
}

function requireDeviceId(body: Record<string, unknown>): C.DeviceId {
  if (typeof body.deviceId !== 'string' || !/^[0-9a-f]{64}$/.test(body.deviceId)) throw new HttpError(400, 'Invalid device ID')
  return body.deviceId
}

function requireHeaderDeviceId(request: IncomingMessage): C.DeviceId {
  const value = request.headers['x-device-id']
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) throw new HttpError(400, 'Missing target device ID')
  return value
}

function channelOptions(body: Record<string, unknown>): C.DNChannelOptions {
  const connection = body.connection === 'shared' || body.connection === 'dedicated' ? body.connection : undefined
  const group = typeof body.group === 'string' && body.group.length > 0 ? body.group : undefined
  const transport = typeof body.transport === 'string' && body.transport.length > 0 ? body.transport : undefined
  return {
    ...(connection === undefined ? {} : { connection }),
    ...(group === undefined ? {} : { group }),
    ...(transport === undefined ? {} : { transport }),
  }
}

function connectOptions(body: Record<string, unknown>): C.DNConnectOptions {
  const options = channelOptions(body)
  return {
    ...(options.group === undefined ? {} : { group: options.group }),
    ...(options.transport === undefined ? {} : { transport: options.transport }),
  }
}

function fileChannelOptions(request: IncomingMessage): C.DNChannelOptions {
  const connection = request.headers['x-connection-policy']
  const group = request.headers['x-channel-group']
  const transport = request.headers['x-transport']
  return {
    ...(connection === 'shared' || connection === 'dedicated' ? { connection } : {}),
    ...(typeof group === 'string' && group.length > 0 ? { group } : {}),
    ...(typeof transport === 'string' && transport.length > 0 ? { transport } : {}),
  }
}

function decodeFileName(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) throw new HttpError(400, 'Missing or invalid file name')
  let name: string
  try { name = decodeURIComponent(value) } catch { throw new HttpError(400, 'Invalid file name encoding') }
  if (name.length === 0 || name.length > 255 || /[\u0000-\u001f]/.test(name)) throw new HttpError(400, 'Invalid file name')
  return name
}

function safeFileName(value: string): string {
  const name = path.basename(value.replace(/\\/g, '/'))
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').slice(0, 180) || 'file.bin'
}

function parseFileSize(value: string | string[] | undefined): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new HttpError(400, 'Invalid file size')
  const size = Number(value)
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES) throw new HttpError(413, 'File exceeds the example transfer limit')
  return size
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const value = Buffer.from(chunk)
    size += value.byteLength
    if (size > JSON_LIMIT) throw new HttpError(413, 'Request body is too large')
    chunks.push(value)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim().length === 0) return {}
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new HttpError(400, 'Request body is not valid JSON') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'Request body must be a JSON object')
  return parsed as Record<string, unknown>
}

function assertLocalRequest(request: IncomingMessage): void {
  const host = request.headers.host ?? ''
  const hostname = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0]!
  if (!isLoopbackHost(hostname)) throw new HttpError(403, 'Explorer is local-only')
  const origin = request.headers.origin
  if (origin) {
    let originHost: string
    try { originHost = new URL(origin).hostname } catch { throw new HttpError(403, 'Invalid request origin') }
    if (!isLoopbackHost(originHost)) throw new HttpError(403, 'Cross-origin requests are not allowed')
  }
}

function isLoopbackHost(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, '')
  return value === 'localhost' || value === '127.0.0.1' || value === '::1'
}

function contentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sendFile(response: ServerResponse, name: string, type: string): void {
  response.writeHead(200, { ...securityHeaders(), 'content-type': type })
  response.end(readFileSync(path.join(PUBLIC_DIR, name)))
}

function sendJson(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { ...securityHeaders(), 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}

function securityHeaders(): Record<string, string> {
  return {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
  }
}
