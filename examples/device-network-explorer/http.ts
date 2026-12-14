/**
 * 工作台的 HTTP 接口。页面定时拉 /api/state 拿完整快照，所有动作都是 POST。
 */
import { createReadStream, readFileSync } from 'node:fs'
import { mkdir, open, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import type * as C from '../../src/index.js'
import { encodeDeviceQr } from '../../src/utilities/qr.js'
import { encodeFileHeader, type FileTransferResult } from './protocols/file.js'
import { encodeMessage, newMessageId, toMessageId } from './protocols/message.js'
import { FILE_PROTOCOL, MESSAGE_PROTOCOL, type ExplorerEvent, type ExplorerRuntime } from './runtime.js'

const JSON_LIMIT = 8 * 1024 * 1024
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public')
/** 导出的连接信息多久之后过期 */
const DESCRIPTION_TTL_MS = 24 * 60 * 60 * 1000

export interface ExplorerServerOptions {
  readonly host: string
  readonly port: number
  readonly stateDir: string
}

/** HTTP 层自己持有的状态：文件记录和已发出的消息 */
interface Session {
  readonly stateDir: string
  readonly files: Map<string, FileTransferResult>
  /** 本机已发出的消息 id。是否已被对端收到要看 records 里有没有对应回执 */
  readonly sent: Set<string>
}
type Route = (explorer: ExplorerRuntime, body: Record<string, unknown>, session: Session, request: IncomingMessage) => Promise<unknown> | unknown

export function startExplorerServer(explorer: ExplorerRuntime, options: ExplorerServerOptions): Promise<{ port: number; close(): Promise<void> }> {
  const session: Session = { stateDir: options.stateDir, files: new Map(), sent: new Set() }
  // 对端发来的文件由协议层落盘，这里登记进可下载列表
  explorer.onFile((result) => { session.files.set(result.id, result) })
  const server = createServer((request, response) => {
    void handle(explorer, request, response, session).catch((error) => {
      if (!response.headersSent) sendJson(response, { error: messageOf(error) }, 400)
      else response.destroy()
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, options.host, () => {
      server.removeListener('error', reject)
      const address = server.address()
      resolve({
        port: typeof address === 'object' && address ? address.port : options.port,
        close: () => new Promise<void>((done, fail) => server.close((error) => error ? fail(error) : done())),
      })
    })
  })
}

async function handle(explorer: ExplorerRuntime, request: IncomingMessage, response: ServerResponse, session: Session): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://localhost')
  if (request.method === 'GET') {
    if (url.pathname === '/') return sendFile(response, 'index.html', 'text/html; charset=utf-8')
    if (url.pathname === '/app.js') return sendFile(response, 'app.js', 'text/javascript; charset=utf-8')
    if (url.pathname === '/app.css') return sendFile(response, 'app.css', 'text/css; charset=utf-8')
    if (url.pathname === '/api/state') return sendJson(response, state(explorer, session))
    if (url.pathname === '/api/description') return sendJson(response, description(explorer))
    if (url.pathname.startsWith('/api/files/')) {
      const item = session.files.get(url.pathname.slice('/api/files/'.length))
      if (!item) return sendJson(response, { error: '文件不存在' }, 404)
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${item.name.replace(/"/g, '')}"` })
      createReadStream(item.path).on('error', () => response.destroy()).pipe(response)
      return
    }
    return sendJson(response, { error: 'not found' }, 404)
  }
  if (request.method !== 'POST') return sendJson(response, { error: 'not found' }, 404)
  const route: Route | undefined = ROUTES[url.pathname.slice(1)]
  if (!route) return sendJson(response, { error: 'not found' }, 404)
  sendJson(response, await route(explorer, request.url === '/api/files/send' ? {} : await readJson(request), session, request))
}

const ROUTES: Record<string, Route> = {
  /** 导入对端的连接信息，并信任它带的公钥 */
  async 'api/peers/add'(explorer, body) {
    if (typeof body.text !== 'string') throw new Error('缺少连接信息')
    return explorer.addPeer(body.text)
  },
  'api/peers/remove'(explorer, body) {
    explorer.removePeer(requireDeviceId(body))
    return { ok: true }
  },
  async 'api/peers/trust'(explorer, body) {
    const deviceId = requireDeviceId(body)
    const device = explorer.runtime.getDevice(deviceId)
    if (!device?.publicKey) throw new Error('设备描述中没有公钥')
    await explorer.runtime.trust(deviceId, device.publicKey)
    return { ok: true }
  },
  async 'api/peers/revoke'(explorer, body) {
    await explorer.runtime.revokeTrust(requireDeviceId(body))
    return { ok: true }
  },
  /** 主动建一条连接，不开业务通道 */
  async 'api/connect'(explorer, body) {
    return publicConnection(await explorer.runtime.connect(requireDeviceId(body), connectOptions(body)))
  },
  async 'api/disconnect'(explorer, body) {
    await explorer.runtime.disconnect(requireDeviceId(body))
    return { ok: true }
  },
  /** 把对端给的 WebRTC 信令交给本机传输 */
  async 'api/signaling/import'(explorer, body) {
    if (typeof body.text !== 'string' || body.text.trim().length === 0) throw new Error('缺少信令内容')
    await explorer.importSignaling(body.text)
    return { ok: true }
  },
  /** 打开一条消息通道。没指定就自动选路 */
  async 'api/chat/open'(explorer, body) {
    const channel = await explorer.openChat(requireDeviceId(body), channelOptions(body))
    return publicChannel(channel)
  },
  async 'api/chat/send'(explorer, body, session) {
    const channel = requireChannel(explorer, body)
    if (typeof body.text !== 'string' || body.text.length === 0) throw new Error('消息不能为空')
    const id = newMessageId()
    const messageId = toMessageId(id)
    await channel.write(encodeMessage(id, body.text))
    session.sent.add(messageId)
    explorer.record({ type: 'message', id: messageId, channelId: channel.id, deviceId: channel.deviceId, direction: 'sent', at: Date.now(), text: body.text })
    return { id: messageId }
  },
  async 'api/chat/close'(explorer, body) {
    await requireChannel(explorer, body).close()
    return { ok: true }
  },
  /** 发送文件。请求体是文件内容，目标设备和文件名放在请求头里 */
  async 'api/files/send'(explorer, _body, session, request) {
    const deviceId = String(request.headers['x-device-id'] ?? '')
    if (!/^[0-9a-f]{64}$/.test(deviceId)) throw new Error('缺少目标设备')
    const name = String(request.headers['x-file-name'] ?? 'file.bin')
    const channel = await explorer.runtime.openChannel(deviceId, FILE_PROTOCOL, {})
    const id = randomUUID()
    const sentDir = path.join(session.stateDir, 'sent')
    await mkdir(sentDir, { recursive: true })
    const destination = path.join(sentDir, `${id}-${path.basename(name).replace(/[^a-zA-Z0-9._-]/g, '_')}`)
    const file = await open(destination, 'wx')
    const hash = createHash('sha256')
    let bytes = 0
    let complete = false
    try {
      await channel.write(encodeFileHeader(name, Number(request.headers['content-length']) || undefined))
      for await (const chunk of request) {
        const data = Uint8Array.from(Buffer.from(chunk))
        hash.update(data)
        bytes += data.byteLength
        await file.write(data)
        await channel.write(data)
      }
      await channel.closeWrite()
      complete = true
    } finally {
      await file.close()
      await channel.close().catch(() => {})
      if (!complete) await rm(destination, { force: true }).catch(() => {})
    }
    const result: FileTransferResult = {
      type: 'file', id, name, bytes, sha256: hash.digest('hex'), direction: 'sent',
      deviceId, channelId: channel.id, ...(channel.connectionId === undefined ? {} : { connectionId: channel.connectionId }),
      path: destination, at: Date.now(),
    }
    session.files.set(id, result)
    explorer.record(result)
    return publicFile(result)
  },
}

/** 本机的连接信息。JSON 形式给页面复制，encoded 是同一份内容的紧凑编码 */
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
    /** 带上本机名字的紧凑编码不改变格式，名字只在 JSON 形式里 */
    json: JSON.stringify({ id: identity.id, name: explorer.name, publicKey, endpoints, expiresAt }, null, 2),
  }
}

function state(explorer: ExplorerRuntime, session: Session): unknown {
  const runtime = explorer.runtime
  const devices = runtime.listDevices().map((device) => {
    const info = runtime.getDeviceState(device.id)
    return {
      id: device.id,
      name: device.name ?? null,
      publicKey: device.publicKey === undefined ? null : Buffer.from(device.publicKey).toString('base64url'),
      endpoints: device.endpoints,
      sources: device.sources,
      /** 本机是否保存了对它的信任记录 */
      trusted: device.publicKey !== undefined && explorer.isLocallyTrusted(device.id, device.publicKey),
      /** Core 对"是否允许它连进来"的评估结果 */
      trust: info.trust,
      connection: info.connection,
      lastError: info.lastError ?? null,
    }
  })
  // 回执是示例协议自己产生的事件，不在 Core 的网络事件里，所以从事件记录里找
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
    events: explorer.records.map(({ seq, at, event }) => ({ seq, at, event: publicEvent(event) })),
    /** 已发出、对端还没确认收到的消息 id */
    awaitingReceipt: [...session.sent].filter((id) => !acknowledged.has(id)),
    /** 本机产生的、页面还没取走的 WebRTC 信令 */
    signaling: explorer.signalingOutbox,
  }
}

function publicConnection(connection: C.DNConnectionInfo): unknown { return { ...connection } }
function publicChannel(channel: C.DNChannelInfo | C.DNChannel): unknown {
  return {
    id: channel.id, deviceId: channel.deviceId, protocol: channel.protocol, group: channel.group,
    ...(channel.connectionId === undefined ? {} : { connectionId: channel.connectionId }),
    state: channel.state,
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
  if (!channel) throw new Error('通道不存在或已关闭')
  return channel
}

function requireDeviceId(body: Record<string, unknown>): C.DeviceId {
  if (typeof body.deviceId !== 'string' || !/^[0-9a-f]{64}$/.test(body.deviceId)) throw new Error('缺少有效的设备 ID')
  return body.deviceId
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
  const options = channelOptions(body) as C.DNConnectOptions
  return options
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const value = Buffer.from(chunk)
    size += value.byteLength
    if (size > JSON_LIMIT) throw new Error('request body is too large')
    chunks.push(value)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim().length === 0) return {}
  const parsed: unknown = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('request body must be a JSON object')
  return parsed as Record<string, unknown>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sendFile(response: ServerResponse, name: string, type: string): void {
  response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
  response.end(readFileSync(path.join(PUBLIC_DIR, name)))
}

function sendJson(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}
