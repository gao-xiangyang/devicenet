/**
 * 鐠佹儳顦純鎴犵捕濞夈劌鍞芥稉顓炵妇閻ㄥ嫬顓归幋椋庮伂閵嗗倸浠涢崶娑楁娴滃绱?
 *   1. 鏉╃偘绗傚▔銊ュ斀娑擃厼绺鹃敍宀€鏁ら張顒佹簚缁変線鎸滅粵鎯ф倳閻ф槒顔?
 *   2. 鏉╃偞甯存穱鈩冧紖閸欐ê瀵查弮鍫曞櫢閺傛壆娅ョ拋? *   3. 閹稿鏁為崘灞艰厬韫囧啰绮伴惃鍕？闂呮柨褰傛穱婵囨た
 *   4. 閺傤厾鍤庨崥搴ㄥ櫢鏉? *
 * 鐎瑰啩绗夐崚銈嗘焽娣団€叉崲閵嗗倽鐨濇潻鐐扮瑐娴滃棙鏁為崘灞艰厬韫囧喛绱濈拫浣告皑閼崇晫婀呴崚鏉块儕濮濄倐鈧柡鈧棁绻栭弰顖涚ゴ鐠囨洘婀囬崝鈥虫珤閻ㄥ嫮瀹崇€规哎鈧? */
import { randomBytes } from 'node:crypto'
import type * as C from '../../../src/contracts/index.js'
import { DNError } from '../../../src/errors.js'
import { HUB_MAX_REGISTER_BYTES, HUB_PROTOCOL_VERSION, parseHubServerMessage, registerSigningInput, type HubRegisterMessage, type HubServerMessage } from './protocol.js'

export interface HubClientOptions {
  /** 濞夈劌鍞芥稉顓炵妇閻?WebSocket 閸︽澘娼冮敍灞肩伐婵?ws://127.0.0.1:18890 */
  readonly url: string
  /** 瑜版挸澧犳惔鏃囶嚉閸忣剙绔烽惃鍕啎婢跺洤鎮?*/
  readonly name: string
  /** 瑜版挸澧犳惔鏃囶嚉閸忣剙绔烽惃鍕伂閻愬箍鈧倹鐦″▎锟犲櫢閺傛壆娅ョ拋鐗堟鐠嬪啰鏁?*/
  getEndpoints(): readonly C.DNDeviceEndpoint[]
  /** 閻ф槒顔囬幋鎰娴犮儱寮锋稊瀣倵濮ｅ繑顐奸弨璺哄煂鐠佹儳顦崚妤勩€冮崣妯哄閺冩儼鐨熼悽?*/
  onDevices(devices: readonly C.DNDeviceAdvertisement[]): void
  /** 濞夈劌鍞芥稉顓炵妇闁焦娼垫穱鈥叉姢閺冩儼鐨熼悽?*/
  onDeliver(message: string): void
  /** 鏉╃偞甯撮悩鑸碘偓浣稿綁閸栨牗妞傜拫鍐暏 */
  onStateChange?(state: HubClientState): void
  /** 闁插秷绻涢崜宥嗘付闂€璺ㄧ搼婢舵矮绠?*/
  readonly maxBackoffMs?: number
  /** 闁插秷绻涙稊瀣閸忓牏鐡戞径姘畽 */
  readonly initialBackoffMs?: number
}

export type HubClientState = 'stopped' | 'connecting' | 'online' | 'offline'

const DEFAULT_MAX_BACKOFF_MS = 30_000
const DEFAULT_INITIAL_BACKOFF_MS = 1_000

export class HubClient implements C.DNTransportProvider {
  readonly name: string
  /** 閸滃奔鎹㈡担鏇犳埂鐎圭偘绱舵潏鎾诲厴娑撳秴鎮撻惃鍕閸ㄥ鎮曢妴鍌氱暊娑撳秵澹欐潪鍊熺箾閹恒儻绱濋崣顏呮Ц鐠佲晜鏁為崘灞艰厬韫囧啫鍤悳鏉挎躬鏉╃偞甯存穱鈩冧紖闁?*/
  readonly type = 'hub' as C.TransportType
  /** 閺冾澀绗夋径宥囨暏娑旂喍绗夐悪顒€宕伴敍姘暈閸愬奔鑵戣箛鍐х瑝閹佃儻娴囨潻鐐村复閿涘本妗堟潻婊€绗夋惔鏃囶嚉鐞氼偊鈧璐熼幏銊ュ娇閻╊喗鐖?*/
  readonly capabilities: C.DNTransportCapabilities = { multiplex: false, dedicated: false }
  private readonly options: HubClientOptions
  private socket: WebSocket | undefined
  private currentState: HubClientState = 'stopped'
  private context: C.DNTransportContext | undefined
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private backoffMs: number
  private generation = 0
  /** 閻ф槒顔囬崥搴㈡暪閸掓壆娈戦崷銊у殠鐠佹儳顦敍灞惧瘻 id 鐠佹壆娼冮敍灞炬煙娓氬灝顕悡褌绗呯痪鍧椻偓姘辩叀 */
  private readonly known = new Map<string, C.DNDeviceAdvertisement>()

  constructor(options: HubClientOptions) {
    if (!/^wss?:\/\/\S+$/.test(options.url)) throw new TypeError('Invalid hub url')
    this.options = options
    this.name = 'hub'
    this.backoffMs = options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS
  }

  /** 濞夈劌鍞芥稉顓炵妇娑撳秵澹欐潪鍊熺箾閹恒儻绱濆▽鈩冩箒閸欘垯浜掗幏銊ュ娇閻ㄥ嫮顏悙?*/
  canDial(): boolean { return false }

  /** 濞夈劌鍞芥稉顓炵妇娑撳秵澹欐潪鍊熺箾閹恒儯鈧竣anDial() 濮樻瓕绻欓弰?false閿涘本顒滅敮鍛婂剰閸愬吀绗呮稉宥勭窗鐞氼偉鐨熼崚?*/
  async dial(): Promise<C.DNTransportConnection> { throw new DNError('CONNECTION_POLICY_UNSUPPORTED', 'The hub does not carry connections') }

  get state(): HubClientState { return this.currentState }

  /** 鏉╃偘绗傚▔銊ュ斀娑擃厼绺鹃獮鍓佹鐠佽埇鈧倷绗夌粵澶屾鐠佹澘鐣幋鎰剁窗閺堝秴濮熼崳銊ㄧ箾娑撳秳绗傛稉宥呯安鐠囥儲灏呮担蹇旀拱閺堝搫鎯庨崝顭掔礉娑斿鎮楁导姘冲殰閸斻劑鍣告潻?*/
  async start(context: C.DNTransportContext): Promise<void> {
    if (this.context) return
    this.context = context
    this.open()
  }

  /** 鐠囬攱鐪伴幎濠佺閺夆€蹭繆娴犮倛娴嗙紒娆戞窗閺嶅洩顔曟径鍥モ偓鍌涚梾閻ф槒顔囬幋鎰閹存牞绻涢幒銉ュ嚒閺傤厽妞傛潻鏂挎礀 false */
  forward(to: string, message: string): boolean {
    return this.send({ type: 'forward', to, message })
  }

  /** 鏉╃偞甯存穱鈩冧紖閸欐ü绨￠妴鍌氭躬缁炬寧妞傜粩瀣煝闁插秵鏌婇惂鏄忣唶閿涘苯鎯侀崚娆庣瑓濞喡ょ箾娑撳﹥妞傛导姘敨娑撳﹥娓堕弬鎵畱 */
  refresh(): void {
    if (this.currentState === 'online') void this.register()
  }

  async stop(): Promise<void> {
    this.generation++
    this.setState('stopped')
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    this.clearTimers()
    this.socket?.close(1000, 'client stopped')
    this.socket = undefined
    this.context = undefined
    this.clearKnown()
  }

  private setState(state: HubClientState): void {
    if (this.currentState === state) return
    this.currentState = state
    this.options.onStateChange?.(state)
  }

  private send(message: unknown): boolean {
    if (this.currentState !== 'online' || !this.socket || this.socket.readyState !== WebSocket.OPEN) return false
    this.socket.send(JSON.stringify(message))
    return true
  }

  /** 瀵ら缚绻涢妴鍌涘灇閸旂喓娅ョ拋鏉挎倵閹靛秶鐣?online閿涙稑銇戠拹銉﹀灗閼板懏鏌囧鈧柈鍊熻泲 scheduleReconnect */
  private open(): void {
    const generation = this.generation
    this.setState('connecting')
    const socket = new WebSocket(this.options.url)
    this.socket = socket
    const stale = (): boolean => generation !== this.generation || this.socket !== socket

    socket.addEventListener('open', () => {
      if (stale()) { socket.close(); return }
      // Close the connection when registration fails. The close handler schedules a retry.
      void this.register().catch(() => { socket.close() })
    })
    socket.addEventListener('message', (event: MessageEvent<string>) => {
      if (stale()) return
      const message = parseHubServerMessage(typeof event.data === 'string' ? event.data : '')
      if (message) this.receive(message)
    })
    // A failed WebSocket attempt may emit error without close. Treat both as one disconnect.
    let settled = false
    const settle = (): void => {
      if (settled) return
      settled = true
      if (stale()) return
      this.clearTimers()
      this.clearKnown()
      this.socket = undefined
      this.setState('offline')
      this.scheduleReconnect()
    }
    socket.addEventListener('close', settle)
    // Do not call close() here. A connection that never opened may throw and emit error again.
    socket.addEventListener('error', settle)
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = undefined
  }

  private clearKnown(): void {
    if (this.known.size === 0) return
    this.known.clear()
    this.options.onDevices([])
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    const wait = this.backoffMs
    this.backoffMs = Math.min(this.backoffMs * 2, this.options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS)
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = undefined; if (this.state === 'offline') this.open() }, wait)
  }

  /** 閻ф槒顔囬張顒佹簚閵嗗倻顒烽崥宥堫洬閻╂牜澧楅張顑锯偓涔甦閵嗕苟once 閸滃矁绻涢幒銉や繆閹?*/
  private async register(): Promise<void> {
    const context = this.context
    if (!context) throw new DNError('NOT_READY', 'Hub client is not started')
    const identity = context.localIdentity
    // 缁涙儳鎮曢崪灞藉絺闁胶鏁ら惃鍕Ц閸氬奔绔存稉顏勵嚠鐠炩槄绱伴崗顒勬寽韫囧懘銆忛弰顖滃殠娑撳﹦娈戠€涙顑佹稉鎻掕埌閹緤绱濋張宥呭缁旑垱瀵滅痪澶哥瑐閸樼喐鏋冩宀€顒?
    const advertisement = {
      id: identity.id,
      publicKey: Buffer.from(identity.publicKey).toString('base64url'),
      endpoints: this.options.getEndpoints(),
      name: this.options.name,
    }
    const unsigned = { version: HUB_PROTOCOL_VERSION as typeof HUB_PROTOCOL_VERSION, id: identity.id, nonce: Buffer.from(randomBytes(18)).toString('base64url'), advertisement }
    const signature = await context.localKey.sign(Buffer.from(registerSigningInput(unsigned), 'utf8'))
    const message: HubRegisterMessage = { type: 'register', ...unsigned, publicKey: Buffer.from(identity.publicKey).toString('base64url'), signature: Buffer.from(signature).toString('base64url') }
    const text = JSON.stringify(message)
    if (Buffer.byteLength(text, 'utf8') > HUB_MAX_REGISTER_BYTES) throw new DNError('RESOURCE_LIMIT', 'Hub registration is too large')
    this.socket?.send(text)
  }

  private receive(message: HubServerMessage): void {
    switch (message.type) {
      case 'welcome':
        this.backoffMs = this.options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS
        this.setState('online')
        this.clearTimers()
        this.heartbeatTimer = setInterval(() => { this.send({ type: 'ping' }) }, Math.max(1_000, message.heartbeatIntervalMs / 2))
        this.replaceKnown(message.devices)
        return
      case 'device':
        this.known.set(message.device.id, message.device)
        this.options.onDevices([...this.known.values()])
        return
      case 'gone':
        this.known.delete(message.id)
        this.options.onDevices([...this.known.values()])
        return
      case 'deliver':
        this.options.onDeliver(message.message)
        return
      case 'reject':
        // 鐞氼偅妲戠涵顔藉珕缂佹繃妞傛稉宥夊櫢鐠囨洩绱伴崥灞肩娑擃亜甯崶鐘辩窗娑撯偓閻╃顫﹂幏鎺嬧偓淇玡neration 閸旂姳绔撮敍宀冾唨鏉╂瑦娼潻鐐村复閻ㄥ嫬鎮楃紒顓濈皑娴犺泛鍙忛柈銊ょ稊鎼?
        this.generation++
        this.clearTimers()
        this.clearKnown()
        this.socket?.close(4003, message.reason)
        this.socket = undefined
        this.setState('offline')
        return
      case 'pong':
        return
    }
  }

  private replaceKnown(devices: readonly C.DNDeviceAdvertisement[]): void {
    this.known.clear()
    for (const device of devices) this.known.set(device.id, device)
    this.options.onDevices([...this.known.values()])
  }
}
