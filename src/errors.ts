import type { DNErrorCode } from './contracts/common.js'

/** The only executable helper needed by this non-functional skeleton. */
export class DNNotImplementedError extends Error {
  constructor(member: string) {
    super(`TODO: ${member}`)
    this.name = 'DNNotImplementedError'
  }
}

export class DNError extends Error {
  readonly code: DNErrorCode
  constructor(code: DNErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'DNError'
    this.code = code
  }
}
