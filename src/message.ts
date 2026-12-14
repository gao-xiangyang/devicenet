import type { DNChannel, Codec, DNMessageOptions, DNMessageChannel } from './contracts/index.js'
import { DNFramedMessageChannel } from './internal/message.js'

/** Wrap a raw DNChannel with one exclusive length-prefixed message reader. */
export function createMessageChannel<T>(channel: DNChannel, codec: Codec<T>, options?: DNMessageOptions): DNMessageChannel<T> {
  return new DNFramedMessageChannel(channel, codec, options)
}
export const textCodec: Codec<string> = {
  encode(value) {
    if (typeof value !== 'string') throw new TypeError('textCodec expects a string')
    return new TextEncoder().encode(value)
  },
  decode(bytes) {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  },
}
export const jsonCodec: Codec<unknown> = {
  encode(value) {
    const text = JSON.stringify(value)
    if (text === undefined) throw new TypeError('jsonCodec cannot encode undefined')
    return new TextEncoder().encode(text)
  },
  decode(bytes) {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown
  },
}
