import type { DeviceIdentity, DeviceEndpoint, DeviceAdvertisement } from '../contracts/index.js'
import type * as C from '../contracts/index.js'
import { NetworkError } from '../errors.js'
import { deriveDeviceId, PUBLIC_KEY_BYTES } from '../internal/identity.js'
/** QR is a versioned description import/export helper, not automatic trust or a new Provider. */
export function encodeDeviceQr(identity: DeviceIdentity, endpoints: readonly DeviceEndpoint[], expiresAt: number): string {
  if (identity.publicKey.length !== PUBLIC_KEY_BYTES || deriveDeviceId(identity.publicKey) !== identity.id) {
    throw new NetworkError('IDENTITY_MISMATCH', 'QR identity does not match its public key')
  }
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new NetworkError('ENDPOINT_INVALID', 'QR expiry must be in the future')
  const advertisement = validateDeviceAdvertisement({ id: identity.id, publicKey: identity.publicKey, endpoints, expiresAt })
  const payload = {
    v: 1,
    id: identity.id,
    publicKey: toBase64Url(identity.publicKey),
    endpoints: advertisement.endpoints.map((endpoint) => ({ ...endpoint })),
    expiresAt,
  }
  const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)))
  const result = `dsh-device:v1:${encoded}`
  if (result.length > 8 * 1024) throw new NetworkError('MESSAGE_TOO_LARGE', 'QR payload is too large')
  return result
}
export function decodeDeviceQr(value: string): DeviceAdvertisement {
  if (typeof value !== 'string' || value.length === 0 || value.length > 8 * 1024) throw new NetworkError('FRAME_INVALID', 'Invalid QR payload')
  const prefix = 'dsh-device:v1:'
  if (!value.startsWith(prefix)) throw new NetworkError('FRAME_INVALID', 'Unsupported QR payload version')
  let payload: Record<string, unknown>
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(value.slice(prefix.length)))
    const parsed = JSON.parse(decoded) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object')
    payload = parsed as Record<string, unknown>
  } catch (error) {
    throw new NetworkError('FRAME_INVALID', 'QR payload is not valid JSON', { cause: error })
  }
  if (payload.v !== 1 || typeof payload.id !== 'string' || typeof payload.publicKey !== 'string' || !Array.isArray(payload.endpoints) || typeof payload.expiresAt !== 'number') {
    throw new NetworkError('FRAME_INVALID', 'QR payload fields are invalid')
  }
  const publicKey = fromBase64Url(payload.publicKey)
  if (publicKey.length !== PUBLIC_KEY_BYTES || deriveDeviceId(publicKey) !== payload.id) {
    throw new NetworkError('IDENTITY_MISMATCH', 'QR identity is invalid')
  }
  if (!Number.isFinite(payload.expiresAt) || payload.expiresAt <= Date.now()) {
    throw new NetworkError('ENDPOINT_INVALID', 'QR payload expiry is invalid or expired')
  }
  return validateDeviceAdvertisement({ id: payload.id, publicKey, endpoints: payload.endpoints as DeviceEndpoint[], expiresAt: payload.expiresAt })
}

export function validateDeviceAdvertisement(value: C.DeviceAdvertisement): C.DeviceAdvertisement {
  if (!value || typeof value !== 'object') throw new NetworkError('ENDPOINT_INVALID', 'Device advertisement is invalid')
  if (!/^[0-9a-f]{64}$/.test(value.id)) throw new NetworkError('ENDPOINT_INVALID', 'Device id is invalid')
  if (!value.publicKey || value.publicKey.length !== PUBLIC_KEY_BYTES || deriveDeviceId(value.publicKey) !== value.id) {
    throw new NetworkError('IDENTITY_MISMATCH', 'Device public key does not match device id')
  }
  if (!Array.isArray(value.endpoints)) throw new NetworkError('ENDPOINT_INVALID', 'Device endpoints are invalid')
  if (value.expiresAt !== undefined && !Number.isFinite(value.expiresAt)) throw new NetworkError('ENDPOINT_INVALID', 'Device expiry is invalid')
  return {
    id: value.id,
    publicKey: Uint8Array.from(value.publicKey),
    endpoints: value.endpoints.map((endpoint) => validateEndpoint(endpoint)),
    ...(value.name === undefined ? {} : { name: value.name }),
    ...(value.expiresAt === undefined ? {} : { expiresAt: value.expiresAt }),
    ...(value.presence === undefined ? {} : { presence: { ...value.presence } }),
  }
}

export function validateEndpoint(value: unknown): DeviceEndpoint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NetworkError('FRAME_INVALID', 'QR endpoint is invalid')
  const endpoint = value as Record<string, unknown>
  if (typeof endpoint.transport !== 'string' || endpoint.transport.length === 0) throw new NetworkError('FRAME_INVALID', 'QR endpoint transport is invalid')
  if (!Object.prototype.hasOwnProperty.call(endpoint, 'address') || endpoint.address === undefined || endpoint.address === null) {
    throw new NetworkError('FRAME_INVALID', 'QR endpoint address is missing')
  }
  if (endpoint.expiresAt !== undefined && (typeof endpoint.expiresAt !== 'number' || !Number.isFinite(endpoint.expiresAt))) {
    throw new NetworkError('FRAME_INVALID', 'QR endpoint expiry is invalid')
  }
  const address = validateAddress(endpoint.address)
  return {
    transport: endpoint.transport,
    address,
    ...(endpoint.expiresAt === undefined ? {} : { expiresAt: endpoint.expiresAt }),
  }
}

const MAX_ADDRESS_BYTES = 16 * 1024
const MAX_ADDRESS_NODES = 1024
const MAX_ADDRESS_DEPTH = 16
const MAX_ADDRESS_STRING = 4096

function validateAddress(value: unknown): unknown {
  const seen = new Set<object>()
  let nodes = 0
  const visit = (current: unknown, depth: number): void => {
    if (depth > MAX_ADDRESS_DEPTH) throw new NetworkError('RESOURCE_LIMIT', 'Endpoint address is too deeply nested')
    if (current === null || typeof current === 'string' || typeof current === 'boolean') {
      if (typeof current === 'string' && current.length > MAX_ADDRESS_STRING) throw new NetworkError('RESOURCE_LIMIT', 'Endpoint address string is too long')
      return
    }
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) throw new NetworkError('FRAME_INVALID', 'Endpoint address contains a non-finite number')
      return
    }
    if (typeof current !== 'object') throw new NetworkError('FRAME_INVALID', 'Endpoint address must contain JSON data')
    if (seen.has(current)) throw new NetworkError('FRAME_INVALID', 'Endpoint address contains a cycle')
    seen.add(current)
    nodes += 1
    if (nodes > MAX_ADDRESS_NODES) throw new NetworkError('RESOURCE_LIMIT', 'Endpoint address contains too many values')
    if (Array.isArray(current)) {
      for (const item of current) visit(item, depth + 1)
    } else {
      const prototype = Object.getPrototypeOf(current)
      if (prototype !== Object.prototype && prototype !== null) throw new NetworkError('FRAME_INVALID', 'Endpoint address must be plain JSON data')
      for (const [key, item] of Object.entries(current)) {
        if (key.length > MAX_ADDRESS_STRING) throw new NetworkError('RESOURCE_LIMIT', 'Endpoint address key is too long')
        visit(item, depth + 1)
      }
    }
    seen.delete(current)
  }
  visit(value, 0)
  let encoded: string
  try { encoded = JSON.stringify(value) } catch (error) { throw new NetworkError('FRAME_INVALID', 'Endpoint address cannot be serialized', { cause: error }) }
  if (encoded === undefined || Buffer.byteLength(encoded, 'utf8') > MAX_ADDRESS_BYTES) throw new NetworkError('RESOURCE_LIMIT', 'Endpoint address is too large')
  return JSON.parse(encoded) as unknown
}

function toBase64Url(bytes: Uint8Array): string { return Buffer.from(bytes).toString('base64url') }
function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('invalid base64url')
  return Uint8Array.from(Buffer.from(value, 'base64url'))
}
