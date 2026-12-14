import { randomBytes } from 'node:crypto'
import type * as C from '../../../src/index.js'

const HEADER_BYTES = 5
const ID_BYTES = 16
const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024
const FRAME_MESSAGE = 0x01
const FRAME_RECEIPT = 0x02

export interface MessageEvent {
  readonly type: 'message'
  readonly id: string
  readonly channelId: string
  readonly deviceId: C.DeviceId
  readonly direction: 'sent' | 'received'
  readonly at: number
  readonly text: string
}

export interface ReceiptEvent {
  readonly type: 'receipt'
  readonly channelId: string
  readonly deviceId: C.DeviceId
  readonly at: number
  readonly messageId: string
}

export type ChatEvent = MessageEvent | ReceiptEvent

export function newMessageId(): Uint8Array { return Uint8Array.from(randomBytes(ID_BYTES)) }

export function toMessageId(id: Uint8Array): string {
  if (id.byteLength !== ID_BYTES) throw new Error('invalid message id')
  return Array.from(id, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function encodeMessage(id: Uint8Array, text: string): Uint8Array {
  if (id.byteLength !== ID_BYTES) throw new Error('invalid message id')
  const body = new TextEncoder().encode(text)
  const length = ID_BYTES + body.byteLength
  if (length > MAX_PAYLOAD_BYTES) throw new Error('message is too large')
  const frame = new Uint8Array(HEADER_BYTES + length)
  frame[0] = FRAME_MESSAGE
  new DataView(frame.buffer).setUint32(1, length)
  frame.set(id, HEADER_BYTES)
  frame.set(body, HEADER_BYTES + ID_BYTES)
  return frame
}

export function encodeReceipt(id: Uint8Array): Uint8Array {
  if (id.byteLength !== ID_BYTES) throw new Error('invalid message id')
  const frame = new Uint8Array(HEADER_BYTES + ID_BYTES)
  frame[0] = FRAME_RECEIPT
  new DataView(frame.buffer).setUint32(1, ID_BYTES)
  frame.set(id, HEADER_BYTES)
  return frame
}

/** Read byte chunks and reconstruct application message frames. */
export async function runMessageHandler(channel: C.DNChannel, emit: (event: ChatEvent) => void): Promise<void> {
  let buffer = new Uint8Array(0)
  for (;;) {
    while (buffer.byteLength >= HEADER_BYTES) {
      const length = new DataView(buffer.buffer, buffer.byteOffset, HEADER_BYTES).getUint32(1)
      const type = buffer[0]
      if (length > MAX_PAYLOAD_BYTES) throw new Error('frame is too large')
      if (type === FRAME_MESSAGE && length < ID_BYTES) throw new Error('message frame is invalid')
      if (type === FRAME_RECEIPT && length !== ID_BYTES) throw new Error('receipt frame is invalid')
      if (type !== FRAME_MESSAGE && type !== FRAME_RECEIPT) throw new Error('unknown frame type')
      if (buffer.byteLength < HEADER_BYTES + length) break

      const payload = buffer.subarray(HEADER_BYTES, HEADER_BYTES + length)
      const id = payload.subarray(0, ID_BYTES)
      if (type === FRAME_MESSAGE) {
        let text: string
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(payload.subarray(ID_BYTES)) } catch {
          throw new Error('message contains invalid UTF-8')
        }
        emit({ type: 'message', id: toMessageId(id), channelId: channel.id, deviceId: channel.deviceId, direction: 'received', at: Date.now(), text })
        await channel.write(encodeReceipt(id))
      } else {
        emit({ type: 'receipt', channelId: channel.id, deviceId: channel.deviceId, at: Date.now(), messageId: toMessageId(id) })
      }
      buffer = buffer.subarray(HEADER_BYTES + length)
    }

    const chunk = await channel.read()
    if (chunk === null) {
      if (buffer.byteLength > 0) throw new Error('message channel ended with an incomplete frame')
      return
    }
    if (buffer.byteLength + chunk.byteLength > HEADER_BYTES + MAX_PAYLOAD_BYTES) {
      throw new Error('message receive buffer exceeded its limit')
    }
    const next = new Uint8Array(buffer.byteLength + chunk.byteLength)
    next.set(buffer)
    next.set(chunk, buffer.byteLength)
    buffer = next
  }
}
