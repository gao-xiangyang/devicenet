/**
 * 挑选本机对外的地址。
 */
import { networkInterfaces } from 'node:os'

/** 网卡名里带这些词的，是虚拟化软件或 VPN 建的网卡，地址只在它自己的虚拟网络里有意义 */
const VIRTUAL_INTERFACE = /vmware|virtualbox|hyper-v|wsl|docker|tap-|loopback|bluetooth|meta|tailscale|zerotier/i

/**
 * 本机可能被对端连上的 IPv4 地址，按可达性从高到低排。全部放进连接信息，由拨号方逐个尝试。
 * 排除：回环、链路本地（169.254.x.x，VPN 和 Tailscale 的虚拟网卡用它）、基准测试段（198.18/198.19，代理的 TUN 网卡常用）。
 * 名字像虚拟网卡的（VMware、Hyper-V、VPN 等）排在后面。判断不了的网卡名仍可能排错，结果不对时用 --advertise-host 指定。
 * 一个地址都没有时回退到回环地址，这样至少本机的其它实例还能连上。
 */
export function listAdvertiseHosts(interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] {
  // 值是"持有这个地址的网卡是不是都像虚拟网卡"。只要有一张不像，就当它是真实地址
  const candidates = new Map<string, boolean>()
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal || isUnroutable(entry.address)) continue
      candidates.set(entry.address, (candidates.get(entry.address) ?? true) && isVirtualInterface(name))
    }
  }
  if (candidates.size === 0) return ['127.0.0.1']
  return [...candidates]
    .sort(([left, leftVirtual], [right, rightVirtual]) => compare(left, leftVirtual, right, rightVirtual))
    .map(([address]) => address)
}

function isUnroutable(address: string): boolean {
  return address === '0.0.0.0' || address.startsWith('169.254.') || /^198\.1[89]\./.test(address)
}

function isVirtualInterface(name: string): boolean {
  return VIRTUAL_INTERFACE.test(name)
}

/** 排序：真实网卡在前；同类里私网地址在前 */
function compare(left: string, leftVirtual: boolean, right: string, rightVirtual: boolean): number {
  if (leftVirtual !== rightVirtual) return leftVirtual ? 1 : -1
  return privateRank(left) - privateRank(right)
}

function privateRank(address: string): number {
  return address.startsWith('10.') ? 0
    : /^172\.(1[6-9]|2\d|3[01])\./.test(address) ? 1
      : /^192\.168\./.test(address) ? 2 : 3
}
