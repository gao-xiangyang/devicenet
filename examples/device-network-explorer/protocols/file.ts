import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, rm } from 'node:fs/promises'
import path from 'node:path'
import type * as C from '../../../src/index.js'

const HEADER_BYTES = 4
const MAX_HEADER_BYTES = 64 * 1024
export const MAX_FILE_BYTES = 256 * 1024 * 1024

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
  readonly path: string
  readonly at: number
}

export function encodeFileHeader(name: string, size?: number): Uint8Array {
  validateFileName(name)
  if (size !== undefined && (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES)) throw new Error('invalid file size')
  const payload = new TextEncoder().encode(JSON.stringify({ name, ...(size === undefined ? {} : { size }) }))
  if (payload.byteLength > MAX_HEADER_BYTES) throw new Error('file header is too large')
  const frame = new Uint8Array(HEADER_BYTES + payload.byteLength)
  new DataView(frame.buffer).setUint32(0, payload.byteLength)
  frame.set(payload, HEADER_BYTES)
  return frame
}

export async function readFileHeader(channel: C.DNChannel): Promise<{ name: string; size?: number; remainder: Uint8Array }> {
  let buffer = new Uint8Array(0)
  for (;;) {
    if (buffer.byteLength >= HEADER_BYTES) {
      const length = new DataView(buffer.buffer, buffer.byteOffset, HEADER_BYTES).getUint32(0)
      if (length === 0 || length > MAX_HEADER_BYTES) throw new Error('file header length is invalid')
      if (buffer.byteLength >= HEADER_BYTES + length) {
        let value: unknown
        try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(HEADER_BYTES, HEADER_BYTES + length))) } catch {
          throw new Error('file header is invalid')
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('file header is invalid')
        const record = value as Record<string, unknown>
        if (typeof record.name !== 'string') throw new Error('file name is missing')
        validateFileName(record.name)
        if (record.size !== undefined && (typeof record.size !== 'number' || !Number.isSafeInteger(record.size) || record.size < 0 || record.size > MAX_FILE_BYTES)) {
          throw new Error('file size is invalid')
        }
        return {
          name: record.name,
          ...(record.size === undefined ? {} : { size: record.size }),
          remainder: buffer.subarray(HEADER_BYTES + length),
        }
      }
    }

    const chunk = await channel.read()
    if (chunk === null) throw new Error('file stream ended before header')
    if (buffer.byteLength + chunk.byteLength > HEADER_BYTES + MAX_HEADER_BYTES + MAX_FILE_BYTES) throw new Error('file header buffer exceeded its limit')
    const combined = new Uint8Array(buffer.byteLength + chunk.byteLength)
    combined.set(buffer)
    combined.set(chunk, buffer.byteLength)
    buffer = combined
  }
}

export async function runFileHandler(channel: C.DNChannel, directory: string, emit: (result: FileTransferResult) => void): Promise<void> {
  await mkdir(directory, { recursive: true })
  const id = randomUUID()
  const { name, size, remainder } = await readFileHeader(channel)
  const safeName = safeFileName(name, id)
  const destination = path.join(directory, `${id}-${safeName}`)
  const file = await open(destination, 'wx')
  const hash = createHash('sha256')
  let bytes = 0
  let complete = false

  const write = async (data: Uint8Array): Promise<void> => {
    if (data.byteLength === 0) return
    bytes += data.byteLength
    if (bytes > MAX_FILE_BYTES || (size !== undefined && bytes > size)) throw new Error('file exceeds the declared size limit')
    await file.writeFile(data)
    hash.update(data)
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
    if (!complete) await rm(destination, { force: true }).catch(() => {})
  }

  await channel.closeWrite()
  emit({
    type: 'file',
    id,
    name,
    bytes,
    sha256: hash.digest('hex'),
    direction: 'received',
    deviceId: channel.deviceId,
    channelId: channel.id,
    ...(channel.connectionId === undefined ? {} : { connectionId: channel.connectionId }),
    path: destination,
    at: Date.now(),
  })
}

function validateFileName(name: string): void {
  if (name.length === 0 || name.length > 255 || /[\u0000-\u001f]/.test(name)) throw new Error('invalid file name')
}

function safeFileName(name: string, fallback: string): string {
  const base = path.basename(name.replace(/\\/g, '/'))
  const safe = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').slice(0, 180)
  return safe && safe !== '.' && safe !== '..' ? safe : `${fallback}.bin`
}
