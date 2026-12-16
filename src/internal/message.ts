import { createLogger, errorCode } from './logger.js'
const log = createLogger('core:message')
import type * as C from '../contracts/index.js'
import { DNError } from '../errors.js'

const HEADER_BYTES = 4
const DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024 * 1024
const FRAME_WRITE_BYTES = 64 * 1024

export class DNFramedMessageChannel<T> implements C.DNMessageChannel<T> {
  private readonly channel: C.DNChannel
  private readonly codec: C.Codec<T>
  private readonly maxMessageBytes: number
  private buffer = new Uint8Array(0)
  private receiving: Promise<C.ReceiveResult<T>> | undefined
  private writing: Promise<void> = Promise.resolve()
  private writeFailure: DNError | undefined
  private ended = false
  private writeClosed = false

  constructor(channel: C.DNChannel, codec: C.Codec<T>, options?: C.DNMessageOptions) {
    log.debug('message.wrap channel=%s', channel.id)
    this.channel = channel
    this.codec = codec
    const max = options?.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES
    if (!Number.isSafeInteger(max) || max < 0) throw new RangeError('maxMessageBytes must be a non-negative safe integer')
    this.maxMessageBytes = max
  }

  send(message: T): Promise<void> {
    if (this.writeFailure) return Promise.reject(this.writeFailure)
    if (this.writeClosed) return Promise.reject(new DNError('CHANNEL_CLOSED', 'Message channel write side is closed'))
    const payload = this.codec.encode(message)
    if (payload.byteLength > this.maxMessageBytes) {
      return Promise.reject(new DNError('MESSAGE_TOO_LARGE', 'Encoded message exceeds the configured limit'))
    }
    const frame = new Uint8Array(HEADER_BYTES + payload.byteLength)
    new DataView(frame.buffer).setUint32(0, payload.byteLength)
    frame.set(payload, HEADER_BYTES)
    const task = this.writing.then(async () => {
      if (this.writeFailure) throw this.writeFailure
      try {
          for (let offset = 0; offset < frame.byteLength; offset += FRAME_WRITE_BYTES) {
            await this.channel.write(frame.slice(offset, Math.min(frame.byteLength, offset + FRAME_WRITE_BYTES)))
          }
      } catch (error) {
        this.writeFailure ??= new DNError('CHANNEL_CLOSED', 'Message channel write failed', { cause: error })
        throw error
      }
    })
    this.writing = task.catch(() => {})
    return task
  }

  receive(): Promise<C.ReceiveResult<T>> {
    if (this.receiving) return Promise.reject(new DNError('CHANNEL_BUSY', 'DNMessageChannel allows one reader'))
    const task = this.readFrame().then((result) => {
      if (result.done) return result
      try {
        return { done: false as const, value: this.codec.decode(result.value) }
      } catch (error) {
        throw new DNError('FRAME_INVALID', 'Message payload could not be decoded', { cause: error })
      }
    })
    this.receiving = task
    task.then(() => {
      if (this.receiving === task) this.receiving = undefined
    }, () => {
      if (this.receiving === task) this.receiving = undefined
    })
    return task
  }

  async closeWrite(): Promise<void> {
    if (this.writeClosed) return
    this.writeClosed = true
    try {
      await this.writing
      await this.channel.closeWrite()
    } catch (error) {
      this.writeFailure ??= new DNError('CHANNEL_CLOSED', 'Message channel close failed', { cause: error })
      throw error
    }
  }
  async close(): Promise<void> {
    await this.closeWrite()
    await this.channel.close()
  }
  abort(error?: Error): void { this.channel.abort(error) }

  private async readFrame(): Promise<C.ReceiveResult<Uint8Array>> {
    for (;;) {
      if (this.buffer.byteLength >= HEADER_BYTES) {
        const length = new DataView(this.buffer.buffer, this.buffer.byteOffset, this.buffer.byteLength).getUint32(0)
        if (length > this.maxMessageBytes) {
          throw new DNError('MESSAGE_TOO_LARGE', 'Incoming message exceeds the configured limit')
        }
        const frameBytes = HEADER_BYTES + length
        if (this.buffer.byteLength >= frameBytes) {
          const payload = this.buffer.slice(HEADER_BYTES, frameBytes)
          this.buffer = this.buffer.slice(frameBytes)
          return { done: false, value: payload }
        }
      }
      if (this.ended) {
        if (this.buffer.byteLength === 0) return { done: true }
        throw new DNError('FRAME_INVALID', 'Message channel ended with a truncated frame')
      }
      const chunk = await this.channel.read()
      if (chunk === null) {
        this.ended = true
        continue
      }
      if (chunk.byteLength === 0) continue
      const combined = new Uint8Array(this.buffer.byteLength + chunk.byteLength)
      combined.set(this.buffer)
      combined.set(chunk, this.buffer.byteLength)
      this.buffer = combined
    }
  }
}
