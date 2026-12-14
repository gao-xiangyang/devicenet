/**
 * 璁惧涓庢敞鍐屼腑蹇冧箣闂寸殑绾垮崗璁€傚鎴风鐨勫彂鐜?Provider銆佷俊浠?Exchange 鍜屾湇鍔＄鍏辩敤杩欎竴浠藉畾涔夈€? *
 * 娑堟伅涓€寰嬫槸 JSON 鏂囨湰甯с€傚鎴风鍙戝嚭鐨勬秷鎭甫 id銆佸叕閽ュ拰绛惧悕锛屾湇鍔＄鍙獙鐧昏娑堟伅鐨勭鍚嶏紱
 * 淇′护鏈韩鍦ㄨ澶囦箣闂寸鍒扮绛惧悕锛屾湇鍔＄涓嶉獙涔熶笉瑙ｆ瀽銆? */
import type { DNDeviceAdvertisement, DNDeviceEndpoint } from '../../../src/contracts/index.js'

export const HUB_PROTOCOL_VERSION = 1

/** 淇′护杞彂甯х殑涓婇檺銆傝澶囬棿淇′护鐨勪笂闄愭槸 64KiB锛岃繖閲岀暀鍑哄皝濂楃殑浣欓噺 */
export const HUB_MAX_FRAME_BYTES = 96 * 1024
/** 鐧昏娑堟伅鐨勪笂闄愩€傝繛鎺ヤ俊鎭噷姣忎釜绔偣鍑犲崄瀛楄妭锛岀暀瓒冲涓紶杈撶殑浣欓噺 */
export const HUB_MAX_REGISTER_BYTES = 64 * 1024

/** 瀹㈡埛绔?鈫?鏈嶅姟绔細鐧昏鏈満銆傜鍚嶈鐩?version銆乮d銆乶once銆乤dvertisement 涓夎€呯殑瑙勮寖涓层€? *  advertisement 鏄嚎涓婄殑褰㈢姸锛氬叕閽ユ槸 base64url 瀛楃涓诧紝涓嶆槸鍐呭瓨閲岀殑 Uint8Array */
export interface HubRegisterMessage {
  readonly type: 'register'
  readonly version: typeof HUB_PROTOCOL_VERSION
  readonly id: string
  readonly publicKey: string
  readonly nonce: string
  readonly advertisement: { readonly id: string; readonly publicKey: string; readonly endpoints: readonly unknown[]; readonly name?: string; readonly expiresAt?: number }
  readonly signature: string
}

/** 瀹㈡埛绔?鈫?鏈嶅姟绔細鎶婁竴鏉¤澶囬棿淇′护杞粰 to銆俶essage 鏄澶囬棿淇′护鐨勫師鏂?*/
export interface HubForwardMessage {
  readonly type: 'forward'
  readonly to: string
  readonly message: string
}

/** 瀹㈡埛绔?鈫?鏈嶅姟绔細淇濇椿 */
export interface HubPingMessage { readonly type: 'ping' }

/** 鏈嶅姟绔粠涓€鏉＄櫥璁版秷鎭噷鍙栧嚭鐨勪笢瑗裤€俿igningInput 涓嶆槸绾夸笂鐨勫瓧娈碉紝鏄寜绾夸笂鍘熸枃绠楀ソ鐨勫緟楠岀鏂囨湰 */
export interface HubRegisterFrame {
  readonly type: 'register'
  readonly id: string
  readonly publicKey: string
  readonly signature: string
  /** 绾夸笂褰㈡€佺殑閫氬憡锛氬叕閽ユ槸 base64url 瀛楃涓层€傜粨鏋勫凡鏍￠獙锛屾湇鍔＄鏍稿鍚庡師鏍峰垎鍙?*/
  readonly advertisement: HubWireAdvertisement
  readonly signingInput: string
}

/** 杩炴帴淇℃伅鍦ㄧ嚎涓婄殑褰㈢姸銆傚叕閽ユ槸 base64url 瀛楃涓诧紝涓嶆槸鍐呭瓨閲岀殑 Uint8Array */
export interface HubWireAdvertisement {
  readonly id: string
  readonly publicKey: string
  readonly endpoints: readonly unknown[]
  readonly name?: string
  readonly expiresAt?: number
}

export type HubClientMessage = HubRegisterFrame | HubForwardMessage | HubPingMessage

/** 鏈嶅姟绔?鈫?瀹㈡埛绔細鐧昏缁撴灉 */
export interface HubWelcomeMessage {
  readonly type: 'welcome'
  readonly heartbeatIntervalMs: number
  /** 褰撳墠鍦ㄧ嚎鐨勫叾瀹冭澶?*/
  readonly devices: readonly DNDeviceAdvertisement[]
}

/** 鏈嶅姟绔?鈫?瀹㈡埛绔細涓€鍙拌澶囦笂绾挎垨鏇存柊浜嗚繛鎺ヤ俊鎭?*/
export interface HubDeviceMessage {
  readonly type: 'device'
  readonly device: DNDeviceAdvertisement
}

/** 鏈嶅姟绔?鈫?瀹㈡埛绔細涓€鍙拌澶囦笅绾夸簡 */
export interface HubGoneMessage { readonly type: 'gone'; readonly id: string }

/** 鏈嶅姟绔?鈫?瀹㈡埛绔細鍒殑璁惧杞潵鐨勪俊浠?*/
export interface HubDeliverMessage { readonly type: 'deliver'; readonly message: string }

/** 鏈嶅姟绔?鈫?瀹㈡埛绔細淇濇椿搴旂瓟 */
export interface HubPongMessage { readonly type: 'pong' }

/** 鏈嶅姟绔?鈫?瀹㈡埛绔細鎷掔粷鐧昏 */
export interface HubRejectMessage { readonly type: 'reject'; readonly reason: string }

export type HubServerMessage = HubWelcomeMessage | HubDeviceMessage | HubGoneMessage | HubDeliverMessage | HubPongMessage | HubRejectMessage

/**
 * 鐧昏娑堟伅閲岀鍚嶇殑瑙勮寖涓层€傚瓧娈甸『搴忓浐瀹氾紝鏈嶅姟绔拰瀹㈡埛绔兘鐢ㄥ畠銆? * advertisement 蹇呴』鏄?JSON 瑙ｆ瀽鍑烘潵鐨勫師鍊硷紙鍏挜鏄?base64url 瀛楃涓诧級锛氭敹鍙戝弻鏂瑰鍚屼竴娈电嚎涓婂師鏂囩鍚嶃€侀獙绛撅紝
 * 涓嶈兘鎷胯浆鎹㈣繃鐨勫唴瀛樺璞℃潵绠椻€斺€旈偅鏍蜂袱杈圭畻鍑烘潵鐨勪覆蹇呯劧涓嶅悓锛岀櫥璁版案杩滈獙涓嶈繃銆? */
export function registerSigningInput(message: { readonly version: number; readonly id: string; readonly nonce: string; readonly advertisement: unknown }): string {
  return `dsh-hub-register:v${message.version}:${message.id}:${message.nonce}:${canonicalJson(message.advertisement)}`
}

/** 绋冲畾鐨?JSON 涓诧細瀵硅薄鐨勯敭鎸夌爜浣嶆帓搴忥紝娌℃湁澶氫綑绌虹櫧銆傜鍚嶄袱杈圭畻鍑烘潵蹇呴』涓€鑷?*/
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return 'null'
}

/** 鎶婁紶杈撶嚎涓婄殑鍊煎綋鎴愬搴旂殑瀹㈡埛绔秷鎭€傜粨鏋勪笉瀵硅繑鍥?undefined锛岀敱璋冪敤鏂瑰喅瀹氭€庝箞澶勭悊 */
export function parseHubClientMessage(text: string): HubClientMessage | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch { return undefined }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (record.type === 'ping') return { type: 'ping' }
  if (record.type === 'forward') {
    if (typeof record.to !== 'string' || !/^[0-9a-f]{64}$/.test(record.to) || typeof record.message !== 'string') return undefined
    return { type: 'forward', to: record.to, message: record.message }
  }
  if (record.type === 'register') {
    if (record.version !== HUB_PROTOCOL_VERSION) return undefined
    if (typeof record.id !== 'string' || !/^[0-9a-f]{64}$/.test(record.id)) return undefined
    if (typeof record.publicKey !== 'string' || typeof record.nonce !== 'string' || record.nonce.length === 0 || typeof record.signature !== 'string') return undefined
    const advertisement = parseAdvertisement(record.advertisement)
    if (!advertisement) return undefined
    return {
      type: 'register' as const,
      id: record.id,
      publicKey: record.publicKey,
      signature: record.signature,
      advertisement: record.advertisement as HubWireAdvertisement,
      signingInput: registerSigningInput({ version: HUB_PROTOCOL_VERSION, id: record.id, nonce: record.nonce, advertisement: record.advertisement }),
    }
  }
  return undefined
}

/** 鎶婁紶杈撶嚎涓婄殑鍊煎綋鎴愬搴旂殑鏈嶅姟绔秷鎭€傜粨鏋勪笉瀵硅繑鍥?undefined */
export function parseHubServerMessage(text: string): HubServerMessage | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch { return undefined }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  switch (record.type) {
    case 'welcome': {
      if (!Array.isArray(record.devices)) return undefined
      const devices: DNDeviceAdvertisement[] = []
      for (const item of record.devices) {
        const advertisement = parseAdvertisement(item)
        if (!advertisement) return undefined
        devices.push(advertisement)
      }
      if (typeof record.heartbeatIntervalMs !== 'number' || !Number.isFinite(record.heartbeatIntervalMs) || record.heartbeatIntervalMs <= 0) return undefined
      return { type: 'welcome', heartbeatIntervalMs: record.heartbeatIntervalMs, devices }
    }
    case 'device': {
      const device = parseAdvertisement(record.device)
      return device ? { type: 'device', device } : undefined
    }
    case 'gone': return typeof record.id === 'string' ? { type: 'gone', id: record.id } : undefined
    case 'deliver': return typeof record.message === 'string' ? { type: 'deliver', message: record.message } : undefined
    case 'pong': return { type: 'pong' }
    case 'reject': return typeof record.reason === 'string' ? { type: 'reject', reason: record.reason } : undefined
    default: return undefined
  }
}

/** 杩炴帴淇℃伅鍦ㄤ紶杈撶嚎涓婄殑褰㈢姸銆傚叕閽ュ繀椤绘槸 base64url 缂栫爜鐨?32 瀛楄妭锛屽苟涓斿拰 id 瀵瑰緱涓?*/
function parseAdvertisement(value: unknown): DNDeviceAdvertisement | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || !/^[0-9a-f]{64}$/.test(record.id)) return undefined
  if (typeof record.publicKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(record.publicKey)) return undefined
  if (!Array.isArray(record.endpoints)) return undefined
  const endpoints: DNDeviceEndpoint[] = []
  for (const item of record.endpoints) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined
    const endpoint = item as Record<string, unknown>
    if (typeof endpoint.transport !== 'string' || endpoint.transport.length === 0) return undefined
    if (endpoint.expiresAt !== undefined && (typeof endpoint.expiresAt !== 'number' || !Number.isFinite(endpoint.expiresAt))) return undefined
    endpoints.push({ transport: endpoint.transport, address: endpoint.address, ...(endpoint.expiresAt === undefined ? {} : { expiresAt: endpoint.expiresAt }) })
  }
  return {
    id: record.id,
    publicKey: Uint8Array.from(Buffer.from(record.publicKey, 'base64url')),
    endpoints,
    ...(typeof record.name === 'string' ? { name: record.name } : {}),
    ...(typeof record.expiresAt === 'number' && Number.isFinite(record.expiresAt) ? { expiresAt: record.expiresAt } : {}),
  }
}

