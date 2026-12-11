/** Optional application message framing; never a Provider. */

export interface Codec<T> {
  encode(value: T): Uint8Array
  decode(bytes: Uint8Array): T
}
export type ReceiveResult<T> =
  | { readonly done: false; readonly value: T }
  | { readonly done: true }
export interface MessageChannel<T> {
  send(message: T): Promise<void>
  receive(): Promise<ReceiveResult<T>>
  closeWrite(): Promise<void>
  close(): Promise<void>
  abort(error?: Error): void
}
export interface MessageOptions { readonly maxMessageBytes?: number }
