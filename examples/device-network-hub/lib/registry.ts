/**
 * 鐠佹儳顦▔銊ュ斀娑擃厼绺鹃妴鍌滄鐠佹澘婀痪鑳啎婢跺洢鈧礁鍨庨崣鎴ｎ啎婢跺洤鍨悰銊ｂ偓浣告躬鐠佹儳顦稊瀣？鏉烆剙褰傛穱鈥叉姢閵? *
 * 鐎瑰啩绗夐惌銉╀壕娣団€叉崲閸忓磭閮撮敍灞肩瘍娑撳秳绻氱€涙ü淇婃禒銈呭敶鐎圭櫢绱伴惂鏄忣唶濞戝牊浼呮宀€顒烽柅姘崇箖鐏忚鲸鏁硅ぐ鏇礉娣団€叉姢閹?to 閸樼喐鐗辨潪顒冭泲閵? * 娣団€叉姢閺堫剝闊╅弰顖濐啎婢跺洣绠ｉ梻瀵割伂閸掓壆顏粵鎯ф倳閻ㄥ嫸绱濋張宥呭缁旑垯绗夋宀嬬礉妤犲瞼顒烽崷銊ヮ嚠缁旑垵顔曟径鍥︾瑐閸嬫哎鈧? */
import { createHash, createPublicKey, verify } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type * as C from '../../../src/contracts/index.js'
import { DEFAULT_WEBSOCKET_LIMITS, acceptWebSocket, isWebSocketUpgrade, type WebSocketConnection, type WebSocketLimits } from './websocket.js'
import { HUB_MAX_FRAME_BYTES, parseHubClientMessage, type HubClientMessage, type HubRegisterFrame, type HubWireAdvertisement } from './protocol.js'

const SPKI_PREFIX = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
/** 閻ф槒顔囨稊瀣閸忎浇顔忛崡鐘垫絻鏉╃偞甯撮惃鍕闂?*/
const REGISTRATION_DEADLINE_MS = 10_000

export interface HubRegistryOptions {
  /** 鐎广垺鍩涚粩顖氱安鐠囥儱顦挎稊鍛絺娑撯偓濞嗏€茬箽濞?*/
  readonly heartbeatIntervalMs?: number
  /** 婢舵矮绠欏▽鈩冩暪閸掗鎹㈡担鏇炴姎鐏忚精顓绘稉鐑樺竴缁?*/
  readonly idleTimeoutMs?: number
  /** 閺堚偓婢舵艾鎮撻弮鍓佹鐠佹澘顦跨亸鎴濆酱鐠佹儳顦?*/
  readonly maxDevices?: number
  readonly limits?: WebSocketLimits
}

export interface HubRegistry {
  /** 閹恒儳顓告稉鈧稉顏勫磳缁狙嗩嚞濮瑰倶鈧倷绗夐弰?WebSocket 鐠囬攱鐪伴幋鏍偓鍛扮Т鏉╁洣绗傞梽鎰閻╁瓨甯撮崗铏竴 socket */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void
  /** 瑜版挸澧犻崷銊у殠閻ㄥ嫯顔曟径?id */
  readonly deviceIds: readonly C.DeviceId[]
  close(): void
}

interface Session {
  readonly id: C.DeviceId
  /** 缁惧じ绗傝ぐ銏♀偓浣烘畱闁艾鎲￠妴鍌氬彆闁姐儲妲哥€涙顑佹稉璇х礉閹碘偓娴犮儴鍏橀惄瀛樺复鎼村繐鍨崠鏍ф倵閸掑棗褰?*/
  readonly advertisement: HubWireAdvertisement
  readonly connection: WebSocketConnection
  lastSeen: number
}

export function createHubRegistry(options: HubRegistryOptions = {}): HubRegistry {
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000
  const idleTimeoutMs = options.idleTimeoutMs ?? heartbeatIntervalMs * 4
  const maxDevices = options.maxDevices ?? 1_000
  const limits = options.limits ?? DEFAULT_WEBSOCKET_LIMITS
  const sessions = new Map<C.DeviceId, Session>()
  /** 瀹稿弶褰欓幍瀣╃稻鏉╂ɑ鐥呴惂鏄忣唶閻ㄥ嫯绻涢幒?*/
  const unidentified = new Map<WebSocketConnection, ReturnType<typeof setTimeout>>()
  const admissionTimer = setInterval(() => sweep(), Math.max(250, Math.floor(idleTimeoutMs / 4)))
  admissionTimer.unref()

  const drop = (session: Session): void => {
    if (sessions.get(session.id) !== session) return
    sessions.delete(session.id)
    broadcast({ type: 'gone', id: session.id })
  }

  /** 閻ф槒顔囩搾鍛閸滃瞼鈹栭梻鑼剁Т閺冨爼鍏橀崷銊ㄧ箹闁插本绔婚悶?*/
  const sweep = (): void => {
    const now = Date.now()
    for (const session of [...sessions.values()]) {
      if (now - session.lastSeen >= idleTimeoutMs) session.connection.close(4000, 'idle timeout')
    }
  }

  const endConnection = (connection: WebSocketConnection): void => {
    const timer = unidentified.get(connection)
    if (timer !== undefined) { clearTimeout(timer); unidentified.delete(connection) }
    for (const session of [...sessions.values()]) {
      if (session.connection === connection) { drop(session); return }
    }
  }

  const handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (!isWebSocketUpgrade(request)) { socket.destroy(); return }
    if (sessions.size + unidentified.size >= maxDevices) { socket.destroy(); return }
    const connection = acceptWebSocket(request, socket, head, limits)
    if (!connection) return
    const deadline = setTimeout(() => { if (unidentified.has(connection)) connection.close(4008, 'register required') }, REGISTRATION_DEADLINE_MS)
    unidentified.set(connection, deadline)
    connection.onClose = () => endConnection(connection)
    connection.onMessage = (text) => { void handle(connection, text) }
  }

  const handle = async (connection: WebSocketConnection, text: string): Promise<void> => {
    if (Buffer.byteLength(text, 'utf8') > HUB_MAX_FRAME_BYTES) { connection.close(1009, 'frame too large'); return }
    const message = parseHubClientMessage(text)
    if (!message) { connection.close(1002, 'invalid message') ; return }
    const session = sessionOf(connection)
    if (message.type === 'register') {
      if (session) { connection.close(1002, 'already registered'); return }
      register(connection, message)
      return
    }
    if (!session) { connection.close(4008, 'register required'); return }
    session.lastSeen = Date.now()
    if (message.type === 'ping') { connection.send(JSON.stringify({ type: 'pong' })); return }
    const target = sessions.get(message.to)
    // 閻╊喗鐖ｆ稉宥呮躬缁炬寧妞傞棃娆撶帛娑撱垹绱旈妴鍌欎繆娴犮倖婀伴煬顐㈢敨閺堝鏅ラ張鐕傜礉閸欐垿鈧焦鏌熸导姘辩搼閸掓媽鍤滃杈╂畱鐡掑懏妞?
    if (target && target !== session) target.connection.send(JSON.stringify({ type: 'deliver', message: message.message }))
  }

  const sessionOf = (connection: WebSocketConnection): Session | undefined => {
    for (const session of sessions.values()) if (session.connection === connection) return session
  }

  const register = (connection: WebSocketConnection, message: HubRegisterFrame): void => {
    const previous = sessions.get(message.id)
    if (message.advertisement.id !== message.id) { connection.close(4003, 'id does not match the advertisement'); return }
    if (previous === undefined && sessions.size >= maxDevices) { connection.close(4004, 'registry full'); return }
    if (!verifyRegisterSignature(message)) { connection.close(4003, 'signature rejected'); return }
    // 闁艾鎲￠柌宀€娈戦崗顒勬寽韫囧懘銆忕亸杈ㄦЦ缁涙儳鎮曢悽銊ф畱闁絼绔撮幎濞库偓鍌氭儊閸掓瑨顔曟径鍥у讲娴犮儳鏁ら懛顏勭箒閻ㄥ嫮顫嗛柦銉ф鐠佸府绱濋崡鎾偓姘啞閸掝偂姹夐惃鍕彆闁姐儻绱?
    // 娑撳鐖堕幐澶婂彆闁姐儱缂撶粩瀣╀繆娴犵粯妞傜亸杈潶閸愭帒鍘栨禍?
    const advertisedKey = message.advertisement.publicKey
    if (advertisedKey !== message.publicKey) { connection.close(4003, 'advertisement key does not match the signer'); return }
    const session: Session = { id: message.id, advertisement: message.advertisement, connection, lastSeen: Date.now() }
    const deadline = unidentified.get(connection)
    if (deadline !== undefined) { clearTimeout(deadline); unidentified.delete(connection) }
    sessions.set(message.id, session)
    // Replace an older registration for the same device.
    previous?.connection.close(4002, 'replaced by a newer connection')
    connection.send(JSON.stringify({ type: 'welcome', heartbeatIntervalMs, devices: [...sessions.values()].filter((item) => item.id !== message.id).map((item) => item.advertisement) }))
    broadcast({ type: 'device', device: message.advertisement }, message.id)
  }

  const broadcast = (message: unknown, except?: C.DeviceId): void => {
    const text = JSON.stringify(message)
    for (const session of [...sessions.values()]) {
      if (session.id === except) continue
      if (!session.connection.send(text)) drop(session)
    }
  }

  return {
    handleUpgrade,
    get deviceIds() { return [...sessions.keys()] },
    close() {
      clearInterval(admissionTimer)
      for (const deadline of unidentified.values()) clearTimeout(deadline)
      unidentified.clear()
      for (const session of [...sessions.values()]) session.connection.close(1001, 'server shutting down')
      sessions.clear()
    },
  }
}

/** 閻ф槒顔囧☉鍫熶紖閻ㄥ嫮顒烽崥宥冣偓鍌氬彆闁姐儱绻€妞ょ粯妲?32 鐎涙濡崢鐔奉潗 Ed25519閿涘苯鑻熸稉?id 韫囧懘銆忛弰顖氱暊閻?SHA-256 */
export function verifyRegisterSignature(message: HubRegisterFrame): boolean {
  const publicKey = Buffer.from(message.publicKey, 'base64url')
  if (publicKey.length !== 32) return false
  if (createHash('sha256').update(publicKey).digest('hex') !== message.id) return false
  try {
    const key = createPublicKey({ key: Buffer.from([...SPKI_PREFIX, ...publicKey]), format: 'der', type: 'spki' })
    return verify(null, Buffer.from(message.signingInput, 'utf8'), key, Buffer.from(message.signature, 'base64url'))
  } catch { return false }
}



