import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const CONTINUATION = 0x0, TEXT = 0x1, BINARY = 0x2, CLOSE = 0x8, PING = 0x9, PONG = 0xa

export interface WebSocketLimits {
  readonly maxMessageBytes: number
  readonly maxFramesPerMinute: number
  readonly maxQueuedBytes: number
  readonly closeTimeoutMs: number
}
export const DEFAULT_WEBSOCKET_LIMITS: WebSocketLimits = {
  maxMessageBytes: 96 * 1024,
  maxFramesPerMinute: 12_000,
  maxQueuedBytes: 2 * 1024 * 1024,
  closeTimeoutMs: 1_000,
}
export interface WebSocketConnection {
  onMessage: (text: string) => void
  onClose?: () => void
  send(text: string): boolean
  close(code?: number, reason?: string): void
  readonly closed: boolean
}

export function isWebSocketUpgrade(request: IncomingMessage): boolean {
  const upgrade = String(request.headers.upgrade ?? '').toLowerCase()
  const connection = String(request.headers.connection ?? '').split(',').some((token) => token.trim().toLowerCase() === 'upgrade')
  return request.method === 'GET' && upgrade === 'websocket' && connection
}

export function acceptWebSocket(request: IncomingMessage, socket: Duplex, head: Buffer, limits: WebSocketLimits = DEFAULT_WEBSOCKET_LIMITS): WebSocketConnection | undefined {
  const key = request.headers['sec-websocket-key']
  if (!isWebSocketUpgrade(request) || typeof key !== 'string' || request.headers['sec-websocket-version'] !== '13' || !validKey(key)) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    return undefined
  }
  const accept = createHash('sha1').update(`${key}${GUID}`).digest('base64')
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`)
  return new ServerWebSocket(socket, head, limits)
}

class ServerWebSocket implements WebSocketConnection {
  private readonly socket: Duplex
  private readonly limits: WebSocketLimits
  private input = Buffer.alloc(0)
  private fragments: Buffer[] = []
  private fragmentBytes = 0
  private frameTimes: number[] = []
  private output: Buffer[] = []
  private outputBytes = 0
  private flushing = false
  private closeSent = false
  private closeAfterFlush = false
  private closedState = false
  private closeTimer: ReturnType<typeof setTimeout> | undefined
  onMessage: (text: string) => void = () => {}
  onClose?: () => void

  constructor(socket: Duplex, head: Buffer, limits: WebSocketLimits) {
    this.socket = socket
    this.limits = limits
    socket.on('data', (chunk: Buffer) => { if (!this.closedState) { this.input = Buffer.concat([this.input, Buffer.from(chunk)]); this.consume() } })
    socket.on('error', () => this.destroy())
    socket.on('close', () => this.destroy())
    socket.on('end', () => this.destroy())
    if (head.length) { this.input = Buffer.from(head); this.consume() }
  }
  get closed(): boolean { return this.closedState }

  send(text: string): boolean {
    if (this.closedState || this.closeSent) return false
    const payload = Buffer.from(text, 'utf8')
    if (payload.length > this.limits.maxMessageBytes) return false
    return this.enqueue(TEXT, payload)
  }
  close(code = 1000, reason = ''): void {
    if (this.closedState || this.closeSent) return
    this.sendClose(code, reason)
  }

  private consume(): void {
    while (!this.closedState) {
      const frame = this.readFrame()
      if (!frame) return
      if (!this.allowFrame()) return
      if (frame.opcode === CLOSE) {
        if (!validClosePayload(frame.payload)) return this.fail(1002, 'invalid close frame')
        if (!this.closeSent) {
          this.closeSent = true
          this.enqueue(CLOSE, frame.payload)
        }
        this.closeAfterFlush = true
        this.flush()
        return
      }
      if (frame.opcode === PING) { if (!this.closeSent) this.enqueue(PONG, frame.payload); continue }
      if (frame.opcode === PONG) continue
      if (frame.opcode === TEXT) {
        if (this.fragments.length) return this.fail(1002, 'unexpected data frame during fragmentation')
        if (frame.fin) { if (!this.deliver(frame.payload)) return }
        else { this.fragments = [frame.payload]; this.fragmentBytes = frame.payload.length }
        continue
      }
      if (frame.opcode === BINARY) return this.fail(1003, 'binary messages are not supported')
      if (frame.opcode === CONTINUATION) {
        if (!this.fragments.length) return this.fail(1002, 'unexpected continuation frame')
        this.fragmentBytes += frame.payload.length
        if (this.fragmentBytes > this.limits.maxMessageBytes) return this.fail(1009, 'message is too large')
        this.fragments.push(frame.payload)
        if (!frame.fin) continue
        const payload = Buffer.concat(this.fragments, this.fragmentBytes)
        this.fragments = []
        this.fragmentBytes = 0
        if (!this.deliver(payload)) return
        continue
      }
      return this.fail(1002, 'unsupported opcode')
    }
  }

  private readFrame(): { fin: boolean; opcode: number; payload: Buffer } | undefined {
    if (this.input.length < 2) return undefined
    const first = this.input[0]!, second = this.input[1]!
    const fin = (first & 0x80) !== 0
    const opcode = first & 0x0f
    if ((first & 0x70) !== 0 || (second & 0x80) === 0) { this.fail(1002, 'invalid client frame flags'); return undefined }
    if (![CONTINUATION, TEXT, BINARY, CLOSE, PING, PONG].includes(opcode)) { this.fail(1002, 'invalid opcode'); return undefined }
    const control = opcode >= 0x8
    if (control && !fin) { this.fail(1002, 'fragmented control frame'); return undefined }

    let length = second & 0x7f
    let offset = 2
    if (length === 126) {
      if (this.input.length < 4) return undefined
      length = this.input.readUInt16BE(2)
      if (length < 126) { this.fail(1002, 'non-minimal frame length'); return undefined }
      offset = 4
    } else if (length === 127) {
      if (this.input.length < 10) return undefined
      const wide = this.input.readBigUInt64BE(2)
      if ((wide & (1n << 63n)) !== 0n || wide <= 65_535n) { this.fail(1002, 'invalid frame length'); return undefined }
      if (wide > BigInt(this.limits.maxMessageBytes)) { this.fail(1009, 'frame is too large'); return undefined }
      length = Number(wide)
      offset = 10
    }
    if ((control && length > 125) || length > this.limits.maxMessageBytes) { this.fail(control ? 1002 : 1009, 'frame is too large'); return undefined }
    const total = offset + 4 + length
    if (this.input.length < total) return undefined
    const mask = this.input.subarray(offset, offset + 4)
    const payload = Buffer.from(this.input.subarray(offset + 4, total))
    for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ mask[i % 4]!
    this.input = this.input.subarray(total)
    return { fin, opcode, payload }
  }

  private allowFrame(): boolean {
    const now = Date.now()
    this.frameTimes = this.frameTimes.filter((at) => now - at < 60_000)
    if (this.frameTimes.length >= this.limits.maxFramesPerMinute) { this.fail(1008, 'too many frames'); return false }
    this.frameTimes.push(now)
    return true
  }
  private deliver(payload: Buffer): boolean {
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(payload) } catch { this.fail(1007, 'invalid UTF-8'); return false }
    try { this.onMessage(text); return true } catch { this.fail(1011, 'message handler failed'); return false }
  }
  private sendClose(code: number, reason: string): void {
    if (!validCloseCode(code)) code = 1000
    const bytes = truncateUtf8(reason, 123)
    const payload = Buffer.alloc(2 + bytes.length)
    payload.writeUInt16BE(code, 0)
    bytes.copy(payload, 2)
    this.closeSent = true
    this.enqueue(CLOSE, payload)
    if (!this.closedState) this.armCloseTimer()
  }
  private fail(code: number, reason: string): void {
    if (this.closedState) return
    if (!this.closeSent) this.sendClose(code, reason)
    this.closeAfterFlush = true
    this.flush()
  }
  private enqueue(opcode: number, payload: Buffer): boolean {
    if (this.closedState) return false
    const header = Buffer.alloc(payload.length < 126 ? 2 : payload.length < 65_536 ? 4 : 10)
    header[0] = 0x80 | opcode
    writeLength(header, payload.length)
    const frame = Buffer.concat([header, payload])
    if (this.outputBytes + frame.length > this.limits.maxQueuedBytes) {
      if (opcode === CLOSE) this.destroy()
      else this.fail(1013, 'send queue is full')
      return false
    }
    this.output.push(frame)
    this.outputBytes += frame.length
    this.flush()
    return true
  }
  private flush(): void {
    if (this.closedState || this.flushing) return
    this.flushing = true
    while (this.output.length) {
      const frame = this.output.shift()!
      this.outputBytes -= frame.length
      let canContinue: boolean
      try { canContinue = this.socket.write(frame) } catch { this.destroy(); return }
      if (!canContinue) {
        this.socket.once('drain', () => { this.flushing = false; this.flush() })
        return
      }
    }
    this.flushing = false
    if (this.closeAfterFlush) this.finishClose()
  }
  private finishClose(): void {
    if (this.closedState || !this.closeAfterFlush || this.output.length) return
    this.socket.end()
    this.armCloseTimer()
  }
  private armCloseTimer(): void {
    if (this.closeTimer) clearTimeout(this.closeTimer)
    this.closeTimer = setTimeout(() => this.destroy(), this.limits.closeTimeoutMs)
    this.closeTimer.unref()
  }
  private destroy(): void {
    if (this.closedState) return
    this.closedState = true
    if (this.closeTimer) clearTimeout(this.closeTimer)
    this.output = []
    this.outputBytes = 0
    this.socket.destroy()
    this.onClose?.()
  }
}
function validKey(value: string): boolean { return /^[A-Za-z0-9+/]{22}==$/.test(value) && Buffer.from(value, 'base64').length === 16 }
function validClosePayload(payload: Buffer): boolean {
  if (payload.length === 1) return false
  if (payload.length === 0) return true
  if (!validCloseCode(payload.readUInt16BE(0))) return false
  try { new TextDecoder('utf-8', { fatal: true }).decode(payload.subarray(2)); return true } catch { return false }
}
function validCloseCode(code: number): boolean {
  return (code >= 3000 && code <= 4999) || [1000,1001,1002,1003,1007,1008,1009,1010,1011,1012,1013,1014].includes(code)
}
function truncateUtf8(value: string, max: number): Buffer {
  const bytes = Buffer.from(value, 'utf8')
  if (bytes.length <= max) return bytes
  let end = max
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--
  const lead = bytes[end]!
  const count = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4
  return bytes.subarray(0, end + (end + count <= max ? count : 0))
}
function writeLength(header: Buffer, length: number): void {
  if (length < 126) { header[1] = length; return }
  if (length < 65_536) { header[1] = 126; header.writeUInt16BE(length, 2); return }
  header[1] = 127
  header.writeBigUInt64BE(BigInt(length), 2)
}
