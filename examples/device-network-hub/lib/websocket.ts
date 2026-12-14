/**
 * 娉ㄥ唽涓績鐢ㄧ殑 WebSocket 鏈嶅姟绔疄鐜般€傚彧鍋氳繖涓湇鍔＄敤寰楀埌鐨勯偅涓€閮ㄥ垎锛? * 鏂囨湰甯с€佸垎鐗囥€佹帺鐮併€佸叧闂彙鎵嬨€佹寜杩炴帴鍜屽叏灞€闄愬埗甯уぇ灏忎笌鏁伴噺銆? *
 * Node 鑷甫 WebSocket 瀹㈡埛绔絾涓嶅甫鏈嶅姟绔紝杩欎釜鍖呬笉涓烘寮曞叆渚濊禆銆? */
import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const OP_CONTINUATION = 0x0
const OP_TEXT = 0x1
const OP_CLOSE = 0x8
const OP_PING = 0x9
const OP_PONG = 0xA

export interface WebSocketLimits {
  /** 鍗曟潯瀹屾暣娑堟伅鐨勪笂闄愶紙鍒嗙墖鎷艰捣鏉ヤ箣鍚庯級 */
  readonly maxMessageBytes: number
  /** 鍚屼竴鏃跺埢鍏佽鐨勫叆绔欏抚閫熺巼锛岃秴杩囧氨鏂紑 */
  readonly maxFramesPerMinute: number
}

export const DEFAULT_WEBSOCKET_LIMITS: WebSocketLimits = { maxMessageBytes: 96 * 1024, maxFramesPerMinute: 12_000 }

export interface WebSocketConnection {
  /** 鏀跺埌涓€鏉″畬鏁寸殑鏂囨湰娑堟伅 */
  onMessage: (text: string) => void
  /** 杩炴帴鏂紑鏃惰皟鐢紝涓嶈鏄洜涓哄绔叧闂€佸嚭閿欒繕鏄湰绔富鍔ㄥ叧闂?*/
  onClose?: () => void
  /** 鍙戜竴鏉℃枃鏈秷鎭€傝繛鎺ュ凡鍏抽棴鏃惰繑鍥?false */
  send(text: string): boolean
  close(code?: number, reason?: string): void
  readonly closed: boolean
}

/** 鍒ゆ柇涓€涓姹傛槸涓嶆槸 WebSocket 鍗囩骇璇锋眰 */
export function isWebSocketUpgrade(request: IncomingMessage): boolean {
  return String(request.headers.upgrade ?? '').toLowerCase() === 'websocket'
}

/**
 * 瀹屾垚鎻℃墜骞舵妸 socket 浜ゆ垚涓€涓繛鎺ャ€俿ocket 灏辨槸 http 鏈嶅姟绔?upgrade 浜嬩欢缁欑殑閭ｄ釜銆? * 璇锋眰澶翠笉瀵规椂鐩存帴閿€姣?socket锛岃繑鍥?undefined銆? */
export function acceptWebSocket(request: IncomingMessage, socket: Duplex, head: Buffer, limits: WebSocketLimits = DEFAULT_WEBSOCKET_LIMITS): WebSocketConnection | undefined {
  const key = request.headers['sec-websocket-key']
  const version = request.headers['sec-websocket-version']
  if (typeof key !== 'string' || key.length === 0 || version !== '13') {
    socket.destroy()
    return undefined
  }
  const accept = createHash('sha1').update(`${key}${GUID}`).digest('base64')
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n'
    + 'Upgrade: websocket\r\n'
    + 'Connection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n`
    + '\r\n',
  )
  return new ServerWebSocket(socket, head, limits)
}

class ServerWebSocket implements WebSocketConnection {
  private readonly socket: Duplex
  private readonly limits: WebSocketLimits
  private buffered = Buffer.alloc(0)
  private fragments: Buffer[] = []
  private fragmentedBytes = 0
  private fragmentedOpcode = 0
  private frames: number[] = []
  private closedState = false
  private sentClose = false
  onMessage: (text: string) => void = () => {}
  onClose: (() => void) | undefined

  constructor(socket: Duplex, head: Buffer, limits: WebSocketLimits) {
    this.socket = socket
    this.limits = limits
    socket.on('data', (chunk: Buffer) => { this.buffered = Buffer.concat([this.buffered, chunk]); this.consume() })
    socket.on('error', () => this.teardown())
    socket.on('close', () => this.teardown())
    socket.on('end', () => this.teardown())
    if (head.length > 0) { this.buffered = Buffer.concat([this.buffered, head]); this.consume() }
  }

  get closed(): boolean { return this.closedState }

  send(text: string): boolean {
    if (this.closedState) return false
    const payload = Buffer.from(text, 'utf8')
    const header = Buffer.alloc(payload.length < 126 ? 2 : payload.length < 65_536 ? 4 : 10)
    header[0] = 0x80 | OP_TEXT
    writeLength(header, payload.length)
    try { this.socket.write(Buffer.concat([header, payload])); return true } catch { this.teardown(); return false }
  }

  close(code = 1000, reason = ''): void {
    if (this.closedState) return
    const reasonBytes = Buffer.from(reason, 'utf8').subarray(0, 123)
    const payload = Buffer.alloc(2 + reasonBytes.length)
    payload.writeUInt16BE(code, 0)
    reasonBytes.copy(payload, 2)
    this.writeFrame(OP_CLOSE, payload)
    this.sentClose = true
    // 缁欏绔暀涓€灏忔鏃堕棿鍥炲叧闂抚锛岀劧鍚庡叧 socket
    setTimeout(() => this.teardown(), 500).unref()
  }

  private consume(): void {
    while (!this.closedState) {
      const frame = this.readFrame()
      if (!frame) return
      if (!this.admitFrame()) return
      if (frame.opcode === OP_CLOSE) {
        if (!this.sentClose) this.writeFrame(OP_CLOSE, frame.payload.subarray(0, 2))
        this.teardown()
        return
      }
      if (frame.opcode === OP_PING) { this.writeFrame(OP_PONG, frame.payload); continue }
      if (frame.opcode === OP_PONG) continue
      if (frame.opcode === OP_TEXT) {
        if (this.fragments.length > 0) return this.fail('a data frame interrupted a fragmented message')
        if (frame.fin) { this.deliver(frame.payload.toString('utf8')); continue }
        this.fragments = [frame.payload]
        this.fragmentedBytes = frame.payload.length
        this.fragmentedOpcode = frame.opcode
        continue
      }
      if (frame.opcode === OP_CONTINUATION) {
        if (this.fragments.length === 0) return this.fail('continuation frame without a started message')
        this.fragmentedBytes += frame.payload.length
        if (this.fragmentedBytes > this.limits.maxMessageBytes) return this.fail('message is too large')
        this.fragments.push(frame.payload)
        if (!frame.fin) continue
        const whole = Buffer.concat(this.fragments)
        this.fragments = []
        this.fragmentedBytes = 0
        this.deliver(whole.toString('utf8'))
        continue
      }
      return this.fail('unsupported opcode')
    }
  }

  private readFrame(): { fin: boolean; opcode: number; payload: Buffer } | undefined {
    if (this.buffered.length < 2) return undefined
    const first = this.buffered[0]!
    const second = this.buffered[1]!
    const fin = (first & 0x80) !== 0
    const opcode = first & 0x0f
    const masked = (second & 0x80) !== 0
    // 瀹㈡埛绔彂鏉ョ殑甯у繀椤诲甫鎺╃爜锛岃繖鏄?RFC 6455 鐨勮姹?
    if (!masked) { this.fail('client frames must be masked'); return undefined }
    let length = second & 0x7f
    let offset = 2
    if (length === 126) {
      if (this.buffered.length < 4) return undefined
      length = this.buffered.readUInt16BE(2)
      offset = 4
    } else if (length === 127) {
      if (this.buffered.length < 10) return undefined
      const wide = this.buffered.readBigUInt64BE(2)
      if (wide > BigInt(this.limits.maxMessageBytes)) { this.fail('message is too large'); return undefined }
      length = Number(wide)
      offset = 10
    }
    if (length > this.limits.maxMessageBytes) { this.fail('message is too large'); return undefined }
    const total = offset + 4 + length
    if (this.buffered.length < total) return undefined
    const mask = this.buffered.subarray(offset, offset + 4)
    const payload = Buffer.from(this.buffered.subarray(offset + 4, total))
    for (let index = 0; index < payload.length; index++) payload[index] = payload[index]! ^ mask[index % 4]!
    this.buffered = this.buffered.subarray(total)
    return { fin, opcode, payload }
  }

  private admitFrame(): boolean {
    const now = Date.now()
    this.frames = this.frames.filter((at) => now - at < 60_000)
    if (this.frames.length >= this.limits.maxFramesPerMinute) { this.fail('too many frames'); return false }
    this.frames.push(now)
    return true
  }

  private deliver(text: string): void {
    try { this.onMessage(text) } catch { this.fail('message handler failed') }
  }

  private writeFrame(opcode: number, payload: Buffer): void {
    const header = Buffer.alloc(payload.length < 126 ? 2 : payload.length < 65_536 ? 4 : 10)
    header[0] = 0x80 | opcode
    writeLength(header, payload.length)
    try { this.socket.write(Buffer.concat([header, payload])) } catch { this.teardown() }
  }

  private fail(reason: string): void {
    if (this.closedState) return
    const payload = Buffer.alloc(2)
    payload.writeUInt16BE(1009, 0)
    this.writeFrame(OP_CLOSE, payload)
    this.sentClose = true
    this.closeReason = reason
    this.teardown()
  }

  private closeReason = ''

  private teardown(): void {
    if (this.closedState) return
    this.closedState = true
    this.socket.destroy()
    this.onClose?.()
  }
}

/** 闀垮害鍐欏湪甯уご绗簩涓瓧鑺傝捣鐨?7 浣嶉噷锛屾斁涓嶄笅鏃剁敤鍚庣画鐨勬墿灞曞瓧鑺?*/
function writeLength(header: Buffer, length: number): void {
  if (length < 126) { header[1] = length; return }
  if (length < 65_536) { header[1] = 126; header.writeUInt16BE(length, 2); return }
  header[1] = 127
  header.writeBigUInt64BE(BigInt(length), 2)
}


