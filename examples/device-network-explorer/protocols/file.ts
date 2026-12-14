/**
 * 示例文件协议：4 字节长度 + JSON 头（name、size），之后直到对端关闭写端为止都是文件内容。
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, rm } from 'node:fs/promises'
import path from 'node:path'
import type * as C from '../../../src/index.js'

const HEADER_BYTES = 4
const MAX_HEADER_BYTES = 64 * 1024

export interface FileTransferResult {
  readonly type: 'file'
  readonly id: string
  readonly name: string
  readonly bytes: number
  readonly sha256: string
  readonly direction: 'sent' | 'received'
  readonly deviceId: C.DeviceId
  readonly channelId: string
  readonly connectionId?: string
  /** 文件在本机的落盘位置，只在服务端使用，不下发给页面 */
  readonly path: string
  readonly at: number
}

export function encodeFileHeader(name: string, size?: number): Uint8Array {
  const payload = new TextEncoder().encode(JSON.stringify({ name, ...(size === undefined ? {} : { size }) }))
  if (payload.byteLength > MAX_HEADER_BYTES) throw new Error('file header is too large')
  const frame = new Uint8Array(HEADER_BYTES + payload.byteLength)
  new DataView(frame.buffer).setUint32(0, payload.byteLength)
  frame.set(payload, HEADER_BYTES)
  return frame
}

/** 读够文件头。返回头和同一次读里跟在头后面的内容。 */
export async function readFileHeader(channel: C.DNChannel): Promise<{ name: string; size?: number; remainder: Uint8Array }> {
  let buffer = new Uint8Array(0)
  for (;;) {
    if (buffer.byteLength >= HEADER_BYTES) {
      const length = new DataView(buffer.buffer, buffer.byteOffset).getUint32(0)
      if (length > MAX_HEADER_BYTES) throw new Error('file header is too large')
      if (buffer.byteLength >= HEADER_BYTES + length) {
        const value = JSON.parse(new TextDecoder().decode(buffer.subarray(HEADER_BYTES, HEADER_BYTES + length))) as { name?: unknown; size?: unknown }
        if (typeof value.name !== 'string' || value.name.length > 255) throw new Error('invalid file name')
        if (value.size !== undefined && (typeof value.size !== 'number' || !Number.isSafeInteger(value.size) || value.size < 0)) throw new Error('invalid file size')
        return { name: value.name, ...(value.size === undefined ? {} : { size: value.size }), remainder: buffer.subarray(HEADER_BYTES + length) }
      }
    }
    const chunk = await channel.read()
    if (chunk === null) throw new Error('file stream ended before header')
    const combined = new Uint8Array(buffer.byteLength + chunk.byteLength)
    combined.set(buffer)
    combined.set(chunk, buffer.byteLength)
    buffer = combined
  }
}

/** 接收一个文件并落盘。完成后 emit 一次结果。 */
export async function runFileHandler(channel: C.DNChannel, directory: string, emit: (result: FileTransferResult) => void): Promise<void> {
  await mkdir(directory, { recursive: true })
  const id = randomUUID()
  const { name, size, remainder } = await readFileHeader(channel)
  const safeName = path.basename(name || `${id}.bin`).replace(/[^a-zA-Z0-9._-]/g, '_') || `${id}.bin`
  const destination = path.join(directory, `${id}-${safeName}`)
  const file = await open(destination, 'wx')
  const hash = createHash('sha256')
  let bytes = 0
  let complete = false
  const write = async (data: Uint8Array): Promise<void> => {
    if (data.byteLength === 0) return
    await file.write(data)
    hash.update(data)
    bytes += data.byteLength
  }
  try {
    await write(remainder)
    for (;;) {
      const chunk = await channel.read()
      if (chunk === null) break
      await write(chunk)
    }
    if (size !== undefined && size !== bytes) throw new Error('file size does not match the advertised size')
    complete = true
  } finally {
    await file.close()
    await channel.closeWrite().catch(() => {})
    if (!complete) await rm(destination, { force: true }).catch(() => {})
  }
  emit({
    type: 'file', id, name: safeName, bytes, sha256: hash.digest('hex'), direction: 'received',
    deviceId: channel.deviceId, channelId: channel.id,
    ...(channel.connectionId === undefined ? {} : { connectionId: channel.connectionId }),
    path: destination, at: Date.now(),
  })
}
