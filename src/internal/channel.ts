import { createLogger, errorCode } from './logger.js'
const log = createLogger('core:channel')
import type * as C from '../contracts/index.js'
import { DNError } from '../errors.js'
import type { DNManagedChannelOptions } from './types.js'

type PendingRead = { resolve: (value: Uint8Array | null) => void; reject: (error: Error) => void }

export class DNManagedChannel implements C.DNChannel {
  private readonly carrier: C.DNChannelIO
  private readonly options: DNManagedChannelOptions
  private readonly queue: Uint8Array[] = []
  private readonly readReleases = new Map<Uint8Array, () => void>()
  private readonly pendingReads: PendingRead[] = []
  private readEnded = false
  private writeEnded = false
  private reading = false
  private writeChain: Promise<void> = Promise.resolve()
  private readonly pendingWriteRejectors = new Set<(error: Error) => void>()
  private pendingWriteBytes = 0
  private pendingReadBytes = 0
  readonly id: string
  readonly deviceId: C.DeviceId
  readonly protocol: C.ProtocolId
  readonly group: string
  readonly connectionId: string
  private _state: C.DNChannelState = 'opening'
  readonly closed: Promise<C.CloseInfo>
  private resolveClosed!: (reason: C.CloseInfo) => void
  private terminal = false
  private terminalError: Error | undefined
  private closeRequested = false
  private readonly signalAbortListener: () => void

  constructor(carrier: C.DNChannelIO, options: DNManagedChannelOptions) {
    this.carrier = carrier
    this.options = options
    this.id = options.id
    this.deviceId = options.deviceId
    this.protocol = options.protocol
    this.group = options.group
    this.connectionId = options.connectionId
    this.closed = new Promise<C.CloseInfo>((resolve) => { this.resolveClosed = resolve })
    this._state = 'open'
    this.signalAbortListener = () => this.abort(new DNError('CANCELLED', 'DNChannel operation was cancelled'))
    this.bindCarrier()
    if (options.signal.aborted) this.signalAbortListener()
    else options.signal.addEventListener('abort', this.signalAbortListener, { once: true })
  }
  get state(): C.DNChannelState { return this._state }
  read(): Promise<Uint8Array | null> {
    if (this.terminal) {
      if (this.terminalError) return Promise.reject(this.terminalError)
      const queued = this.queue.shift()
      if (queued) {
        this.readReleases.get(queued)?.()
        this.readReleases.delete(queued)
        this.pendingReadBytes = Math.max(0, this.pendingReadBytes - queued.byteLength)
        this.resumeCarrier()
        return Promise.resolve(queued)
      }
      return Promise.resolve(null)
    }
    try { this.options.assertUsable() } catch (error) { return Promise.reject(error) }
    if (this.reading) return Promise.reject(new DNError('CHANNEL_BUSY', 'DNChannel allows one reader'))
    this.reading = true
    const queued = this.queue.shift()
    if (queued) {
      this.readReleases.get(queued)?.()
      this.readReleases.delete(queued)
      this.pendingReadBytes = Math.max(0, this.pendingReadBytes - queued.byteLength)
      this.reading = false
      this.resumeCarrier()
      return Promise.resolve(queued)
    }
    if (this.readEnded) {
      this.reading = false
      return Promise.resolve(null)
    }
    return new Promise<Uint8Array | null>((resolve, reject) => {
      this.pendingReads.push({ resolve, reject })
    })
  }
  write(data: Uint8Array): Promise<void> {
    if (this.terminal) return Promise.reject(this.terminalError ?? new DNError('CHANNEL_CLOSED', 'DNChannel write side is closed'))
    try { this.options.assertUsable() } catch (error) { return Promise.reject(error) }
    if (this.writeEnded || this._state === 'closed' || this._state === 'aborted') return Promise.reject(new DNError('CHANNEL_CLOSED', 'DNChannel write side is closed'))
    if (data.byteLength === 0) return Promise.resolve()
    if (data.byteLength > this.options.maxPendingWriteBytes || this.pendingWriteBytes + data.byteLength > this.options.maxPendingWriteBytes) {
      log.error('channel.write.limit id=%s', this.id)
      return Promise.reject(new DNError('RESOURCE_LIMIT', 'DNChannel write buffer limit exceeded'))
    }
    const releaseGlobal = this.options.reserveWriteBytes(data.byteLength)
    const copy = Uint8Array.from(data)
    this.pendingWriteBytes += copy.byteLength
    const task = this.writeChain.then(() => this.writeChunk(copy)).finally(() => {
      this.pendingWriteBytes -= copy.byteLength
      releaseGlobal()
    })
    const guarded = new Promise<void>((resolve, reject) => {
      let settled = false
      const rejectPending = (error: Error) => {
        if (settled) return
        settled = true
        reject(error)
      }
      this.pendingWriteRejectors.add(rejectPending)
      task.then(() => {
        if (settled) return
        settled = true
        this.pendingWriteRejectors.delete(rejectPending)
        resolve()
      }, (error: unknown) => {
        if (settled) return
        settled = true
        this.pendingWriteRejectors.delete(rejectPending)
        reject(error instanceof Error ? error : new Error(String(error)))
      })
    })
    this.writeChain = guarded.catch(() => {})
    return guarded
  }
  async closeWrite(): Promise<void> {
    log.debug('channel.closeWrite id=%s', this.id)
    if (this.writeEnded) return
    if (this.terminal) {
      if (this.terminalError) throw this.terminalError
      return
    }
    await this.writeChain
    this.writeEnded = true
    await new Promise<void>((resolve, reject) => {
      const onFinish = () => { cleanup(); resolve() }
      const onError = (error: Error) => { cleanup(); reject(error) }
      const cleanup = () => {
        this.carrier.removeListener('finish', onFinish)
        this.carrier.removeListener('error', onError)
      }
      this.carrier.once('finish', onFinish)
      this.carrier.once('error', onError)
      this.carrier.end()
    }).catch((error) => {
      this.abort(error instanceof Error ? error : new Error(String(error)))
      throw error
    })
    if (this._state === 'open') this._state = 'half-closed'
  }
  async close(): Promise<void> {
    if (this.terminal) return
    this.closeRequested = true
    const closing = (async () => {
      try { await this.closeWrite() } catch { /* abort below */ }
      if (!this.terminal) await this.closed
    })()
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>((resolve) => {
      timeoutId = setTimeout(() => {
        this.abort(new DNError('CONNECT_TIMEOUT', 'DNChannel close timed out'))
        resolve()
      }, this.options.closeTimeoutMs)
    })
    try {
      await Promise.race([closing, timeout])
    } finally {
      if (timeoutId) clearTimeout(timeoutId)
    }
  }
  abort(error?: Error): void {
    if (this.terminal) return
    const reason = error ?? new Error('DNChannel aborted')
    this._state = 'aborted'
    try { this.carrier.destroy(reason) } catch { /* already destroyed */ }
    const code = reason instanceof DNError ? reason.code : 'CHANNEL_CLOSED'
    this.finish({ kind: 'aborted', error: { code, message: reason.message } })
  }
  snapshot(): C.DNChannelInfo {
    return {
      id: this.id,
      deviceId: this.deviceId,
      protocol: this.protocol,
      group: this.group,
      connectionId: this.connectionId,
      state: this._state,
      direction: this.options.direction,
      openedAt: this.options.openedAt,
    }
  }
  private bindCarrier(): void {
    this.carrier.on('data', (chunk: Uint8Array) => this.onData(chunk))
    this.carrier.on('end', () => {
      this.readEnded = true
      this.resolvePendingReads()
      if (this.writeEnded && !this.terminal) this.finish({ kind: 'normal' })
    })
    this.carrier.on('error', (error: Error) => {
      if (!this.terminal) {
        this._state = 'aborted'
        this.finish({ kind: 'aborted', error: { code: 'CHANNEL_CLOSED', message: error.message } })
      }
    })
    this.carrier.on('close', () => {
      if (this.terminal) return
      if (this.closeRequested || (this.readEnded && this.writeEnded)) {
        this.finish({ kind: 'normal' })
        return
      }
      this.finish({ kind: 'aborted', error: { code: 'CONNECTION_LOST', message: 'Underlying channel closed unexpectedly' } })
    })
  }
  private onData(chunk: Uint8Array): void {
    if (this.terminal || chunk.byteLength === 0) return
    const pending = this.pendingReads.shift()
    if (pending) {
      try {
        this.options.assertUsable()
        pending.resolve(Uint8Array.from(chunk))
      } catch (error) {
        pending.reject(error instanceof Error ? error : new Error(String(error)))
        this.abort(error instanceof Error ? error : new Error(String(error)))
      } finally { this.reading = false }
      return
    }
    let release: () => void
    try {
      release = this.options.reserveReadBytes(chunk.byteLength)
    } catch (error) {
      this.abort(error instanceof Error ? error : new Error(String(error)))
      return
    }
    const copy = Uint8Array.from(chunk)
    this.pendingReadBytes += copy.byteLength
    this.readReleases.set(copy, release)
    this.queue.push(copy)
    if (this.pendingReadBytes >= this.options.maxReadBufferBytes) this.carrier.pause()
    void release
  }
  private resolvePendingReads(): void {
    if (!this.readEnded || this.queue.length > 0) return
    for (const pending of this.pendingReads.splice(0)) {
      this.reading = false
      pending.resolve(null)
    }
  }
  private async writeChunk(data: Uint8Array): Promise<void> {
    if (this.terminal || this._state === 'closed' || this._state === 'aborted') throw new DNError('CHANNEL_CLOSED', 'DNChannel write side is closed')
    this.options.assertUsable()
    await new Promise<void>((resolve, reject) => {
      const callback = (error?: Error | null) => error ? reject(error) : resolve()
      try {
        this.carrier.write(Buffer.from(data), callback)
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }
  private resumeCarrier(): void {
    this.carrier.resume()
  }
  private finish(reason: C.CloseInfo): void {
    log.info('channel.finish id=%s connection=%s kind=%s code=%j', this.id, this.connectionId, reason.kind, reason.kind === 'aborted' ? reason.error.code : '-')
    if (this.terminal) return
    this.terminal = true
    if (reason.kind === 'normal') {
      this._state = 'closed'
    } else {
      this._state = 'aborted'
      const error = new DNError(reason.error.code, reason.error.message)
      this.terminalError = error
      for (const pending of this.pendingReads.splice(0)) {
        this.reading = false
        pending.reject(error)
      }
    }
    const writeError = reason.kind === 'aborted'
      ? new DNError(reason.error.code, reason.error.message)
      : new DNError('CHANNEL_CLOSED', 'DNChannel closed')
    for (const reject of [...this.pendingWriteRejectors]) reject(writeError)
    this.pendingWriteRejectors.clear()
    if (reason.kind === 'aborted') {
      for (const release of this.readReleases.values()) release()
      this.readReleases.clear()
      this.queue.length = 0
      this.pendingReadBytes = 0
    } else {
      this.resolvePendingReads()
    }
    this.options.signal.removeEventListener('abort', this.signalAbortListener)
    this.options.onClosed(reason)
    this.resolveClosed(reason)
  }
}
