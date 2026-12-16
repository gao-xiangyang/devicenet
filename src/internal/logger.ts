import debug from 'debug'
import { DNError } from '../errors.js'

/** Namespaced diagnostics; never change the host's DEBUG configuration. */
export function createLogger(namespace: string) {
  const info = debug(`devicenet:${namespace}`)
  return { info, debug: info.extend('trace'), error: info.extend('error') }
}

/** Do not serialize arbitrary errors: their messages may contain credentials or payloads. */
export function errorCode(error: unknown): string {
  return error instanceof DNError ? error.code : 'UNKNOWN'
}
