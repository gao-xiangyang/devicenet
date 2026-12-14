import { createHash } from 'node:crypto'
import type { DNDeviceAdvertisement, DNDeviceEndpoint } from '../../../src/contracts/index.js'

export const HUB_PROTOCOL_VERSION = 1
export const HUB_MAX_FRAME_BYTES = 96 * 1024
export const HUB_MAX_REGISTER_BYTES = 64 * 1024
export const HUB_MAX_ENDPOINTS = 32
export const HUB_MAX_ADVERTISEMENT_BYTES = 16 * 1024

export interface HubRegisterMessage {
  readonly type: 'register'
  readonly version: typeof HUB_PROTOCOL_VERSION
  readonly id: string
  readonly publicKey: string
  readonly nonce: string
  readonly advertisement: HubWireAdvertisement
  readonly signature: string
}
export interface HubForwardMessage { readonly type: 'forward'; readonly to: string; readonly message: string }
export interface HubPingMessage { readonly type: 'ping' }
export interface HubRegisterFrame {
  readonly type: 'register'
  readonly id: string
  readonly publicKey: string
  readonly nonce: string
  readonly signature: string
  readonly advertisement: HubWireAdvertisement
  readonly signingInput: string
}
export interface HubWireAdvertisement {
  readonly id: string
  readonly publicKey: string
  readonly endpoints: readonly unknown[]
  readonly name?: string
  readonly expiresAt?: number
}
export type HubClientMessage = HubRegisterFrame | HubForwardMessage | HubPingMessage
export interface HubWelcomeMessage { readonly type: 'welcome'; readonly heartbeatIntervalMs: number; readonly devices: readonly DNDeviceAdvertisement[] }
export interface HubDeviceMessage { readonly type: 'device'; readonly device: DNDeviceAdvertisement }
export interface HubGoneMessage { readonly type: 'gone'; readonly id: string }
export interface HubDeliverMessage { readonly type: 'deliver'; readonly message: string }
export interface HubPongMessage { readonly type: 'pong' }
export interface HubRejectMessage { readonly type: 'reject'; readonly reason: string }
export interface HubUndeliveredMessage { readonly type: 'undelivered'; readonly to: string; readonly negotiationId: string; readonly reason: string }
export type HubServerMessage = HubWelcomeMessage | HubDeviceMessage | HubGoneMessage | HubDeliverMessage | HubPongMessage | HubRejectMessage | HubUndeliveredMessage

export function registerSigningInput(message: { readonly version: number; readonly id: string; readonly nonce: string; readonly advertisement: unknown }): string {
  return `devicenet-hub-register:v${message.version}:${message.id}:${message.nonce}:${canonicalJson(message.advertisement)}`
}
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value) ?? 'null'
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return 'null'
}

export function parseHubClientMessage(text: string): HubClientMessage | undefined {
  if (Buffer.byteLength(text, 'utf8') > HUB_MAX_FRAME_BYTES) return undefined
  let value: unknown
  try { value = JSON.parse(text) } catch { return undefined }
  if (!isRecord(value)) return undefined
  if (value.type === 'ping') return { type: 'ping' }
  if (value.type === 'forward') {
    if (!isDeviceId(value.to) || typeof value.message !== 'string' || Buffer.byteLength(value.message, 'utf8') > HUB_MAX_REGISTER_BYTES) return undefined
    return { type: 'forward', to: value.to, message: value.message }
  }
  if (value.type !== 'register' || value.version !== HUB_PROTOCOL_VERSION || !isDeviceId(value.id)) return undefined
  if (!isBase64Url(value.publicKey, 43) || !isBase64Url(value.nonce, 24) || !isBase64Url(value.signature, 86)) return undefined
  const advertisement = parseAdvertisement(value.advertisement)
  if (!advertisement || advertisement.id !== value.id || advertisement.publicKey !== value.publicKey) return undefined
  return {
    type: 'register', id: value.id, publicKey: value.publicKey, nonce: value.nonce,
    signature: value.signature, advertisement,
    signingInput: registerSigningInput({ version: HUB_PROTOCOL_VERSION, id: value.id, nonce: value.nonce, advertisement: value.advertisement }),
  }
}

export function parseHubServerMessage(text: string): HubServerMessage | undefined {
  if (Buffer.byteLength(text, 'utf8') > HUB_MAX_FRAME_BYTES) return undefined
  let value: unknown
  try { value = JSON.parse(text) } catch { return undefined }
  if (!isRecord(value)) return undefined
  switch (value.type) {
    case 'welcome': {
      if (!Array.isArray(value.devices) || value.devices.length > 256) return undefined
      if (typeof value.heartbeatIntervalMs !== 'number' || !Number.isSafeInteger(value.heartbeatIntervalMs) || value.heartbeatIntervalMs < 1_000 || value.heartbeatIntervalMs > 60_000) return undefined
      const devices: DNDeviceAdvertisement[] = []
      for (const item of value.devices) {
        const advertisement = parseAdvertisement(item)
        if (!advertisement) return undefined
        devices.push(toDeviceAdvertisement(advertisement))
      }
      return { type: 'welcome', heartbeatIntervalMs: value.heartbeatIntervalMs, devices }
    }
    case 'device': {
      const device = parseAdvertisement(value.device)
      return device ? { type: 'device', device: toDeviceAdvertisement(device) } : undefined
    }
    case 'gone': return isDeviceId(value.id) ? { type: 'gone', id: value.id } : undefined
    case 'deliver':
      return typeof value.message === 'string' && Buffer.byteLength(value.message, 'utf8') <= HUB_MAX_REGISTER_BYTES ? { type: 'deliver', message: value.message } : undefined
    case 'pong': return { type: 'pong' }
    case 'reject': return typeof value.reason === 'string' && value.reason.length <= 256 ? { type: 'reject', reason: value.reason } : undefined
    case 'undelivered':
      return isDeviceId(value.to) && typeof value.negotiationId === 'string' && value.negotiationId.length > 0
        && value.negotiationId.length <= 128 && typeof value.reason === 'string' && value.reason.length <= 256
        ? { type: 'undelivered', to: value.to, negotiationId: value.negotiationId, reason: value.reason } : undefined
    default: return undefined
  }
}

function parseAdvertisement(value: unknown): HubWireAdvertisement | undefined {
  if (!isRecord(value) || !isDeviceId(value.id) || !isBase64Url(value.publicKey, 43)) return undefined
  const publicKey = Buffer.from(value.publicKey, 'base64url')
  if (publicKey.byteLength !== 32 || createHash('sha256').update(publicKey).digest('hex') !== value.id) return undefined
  if (!Array.isArray(value.endpoints) || value.endpoints.length > HUB_MAX_ENDPOINTS) return undefined
  const endpoints: DNDeviceEndpoint[] = []
  for (const item of value.endpoints) {
    if (!isRecord(item) || typeof item.transport !== 'string' || item.transport.length === 0 || item.transport.length > 64) return undefined
    if (!Object.prototype.hasOwnProperty.call(item, 'address') || item.address === null) return undefined
    if (item.expiresAt !== undefined && (typeof item.expiresAt !== 'number' || !Number.isSafeInteger(item.expiresAt) || item.expiresAt <= 0)) return undefined
    let addressText: string | undefined
    try { addressText = JSON.stringify(item.address) } catch { return undefined }
    if (addressText === undefined || Buffer.byteLength(addressText, 'utf8') > 8 * 1024) return undefined
    endpoints.push({ transport: item.transport, address: item.address, ...(item.expiresAt === undefined ? {} : { expiresAt: item.expiresAt }) })
  }
  if (value.name !== undefined && (typeof value.name !== 'string' || value.name.length > 128 || /[\u0000-\u001f]/.test(value.name))) return undefined
  if (value.expiresAt !== undefined && (typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= 0)) return undefined
  const advertisement: HubWireAdvertisement = {
    id: value.id, publicKey: value.publicKey, endpoints,
    ...(typeof value.name === 'string' ? { name: value.name } : {}),
    ...(value.expiresAt === undefined ? {} : { expiresAt: value.expiresAt }),
  }
  const serialized = JSON.stringify(advertisement)
  if (serialized === undefined || Buffer.byteLength(serialized, 'utf8') > HUB_MAX_ADVERTISEMENT_BYTES) return undefined
  return advertisement
}
function toDeviceAdvertisement(value: HubWireAdvertisement): DNDeviceAdvertisement {
  return {
    id: value.id,
    publicKey: Uint8Array.from(Buffer.from(value.publicKey, 'base64url')),
    endpoints: value.endpoints as readonly DNDeviceEndpoint[],
    ...(value.name === undefined ? {} : { name: value.name }),
    ...(value.expiresAt === undefined ? {} : { expiresAt: value.expiresAt }),
  }
}
function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value) }
function isDeviceId(value: unknown): value is string { return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) }
function isBase64Url(value: unknown, length: number): value is string { return typeof value === 'string' && value.length === length && /^[A-Za-z0-9_-]+$/.test(value) }
