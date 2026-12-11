import type { NetworkErrorCode } from './contracts/common.js'

/** The only executable helper needed by this non-functional skeleton. */
export class NotImplementedError extends Error {
  constructor(member: string) {
    super(`TODO: ${member}`)
    this.name = 'NotImplementedError'
  }
}

export class NetworkError extends Error {
  readonly code: NetworkErrorCode
  constructor(code: NetworkErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'NetworkError'
    this.code = code
  }
}
