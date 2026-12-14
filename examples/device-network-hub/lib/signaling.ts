/**
 * 鎶婃墜宸ヤ俊浠ゆ帴鍒版敞鍐屼腑蹇冧笂銆備笉鏂伴€犱竴绉嶄俊浠わ細绛惧悕銆侀獙绛俱€侀槻閲嶆斁浠嶇劧鍏ㄥ湪
 * ManualSignalingExchange 閲岋紝杩欓噷鍙仛鎼繍鈥斺€? *   鍙戯細Exchange 浜у嚭鐨勭鍚嶆枃鏈?鈫?娉ㄥ唽涓績 鈫?鐩爣璁惧
 *   鏀讹細娉ㄥ唽涓績閫佹潵鐨勬枃鏈?鈫?Exchange.importMessage()锛屽拰鎵嬪伐绮樿创璧板悓涓€鏉¤矾
 *
 * 鎵€浠ユ墜宸ュ鍒跺拰缁忔湇鍔″櫒杞彂鍙互鍚屾椂瀛樺湪锛屼簰鐩镐笉褰卞搷銆? */

/** 淇′护浜ゆ崲鏈哄鎼繍闇€瑕佹毚闇茬殑閮ㄥ垎 */
export interface SignalingCarrier {
  /** 鐧昏涓€涓嚭绔欑洃鍚€呫€侲xchange 姣忎骇鍑轰竴鏉＄鍚嶆枃鏈氨璋冪敤瀹?*/
  onOutgoing(listener: (text: string) => void): () => void
  /** 鎶婁竴鏉＄鍚嶆枃鏈氦缁欐湰鏈恒€傞獙绛俱€佽繃鏈熴€侀噸鏀炬鏌ラ兘鍦ㄨ繖閲岄潰 */
  importMessage(text: string, signal?: AbortSignal): Promise<void>
}

/** 娉ㄥ唽涓績杩炴帴瀵逛俊浠ゆ毚闇茬殑閮ㄥ垎 */
export interface HubSignalingLink {
  /** 璇锋眰鎶婁竴鏉′俊浠よ浆缁欑洰鏍囪澶囥€傛病鐧昏鎴愬姛鎴栬繛鎺ュ凡鏂椂杩斿洖 false */
  forward(to: string, message: string): boolean
}

/**
 * 璁?Exchange 浜у嚭鐨勬瘡鏉′俊浠ら兘缁忔敞鍐屼腑蹇冭浆璧般€傝繑鍥炵殑鍑芥暟鐢ㄦ潵鍋滄銆? * 鐩爣璁惧浠庢秷鎭殑 to 瀛楁閲屽彇锛屽拰鎵嬪伐澶嶅埗鏃剁湅鍒扮殑鏄悓涓€娈垫枃鏈€? */
export function attachSignalingToHub(exchange: SignalingCarrier, link: HubSignalingLink): () => void {
  return exchange.onOutgoing((text) => {
    const to = recipientOf(text)
    if (to !== undefined) link.forward(to, text)
  })
}

/** 淇′护娑堟伅鐨?to 瀛楁銆備笉鏄悎娉?JSON 鎴栬€呮病鏈?to 鏃惰繑鍥?undefined */
function recipientOf(text: string): string | undefined {
  try {
    const to = (JSON.parse(text) as { to?: unknown }).to
    return typeof to === 'string' ? to : undefined
  } catch { return undefined }
}

