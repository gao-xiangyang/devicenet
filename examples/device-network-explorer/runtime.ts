import path from 'node:path'
import type * as C from '../../src/index.js'
import { createDeviceNetwork } from '../../src/create.js'
import { DNFileIdentityStore, DNFileManualDeviceStore, DNFileTrustStore } from '../../src/builtins/stores.js'
import { DNLocalTrustProvider } from '../../src/builtins/trust/local.js'
import { DNManualDiscoveryProvider } from '../../src/builtins/discovery/manual.js'
import { DNMdnsDiscoveryProvider } from '../../src/builtins/discovery/mdns.js'
import { DNRelayTransportProvider } from '../../src/builtins/transport/libp2p/relay.js'
import { DNTcpTransportProvider } from '../../src/builtins/transport/libp2p/tcp.js'
import { DNWebRTCTransportProvider } from '../../src/builtins/transport/webrtc/transport.js'
import { DNManualSignalingExchange } from '../../src/utilities/signaling/manual.js'
import { decodeDeviceQr, validateDeviceAdvertisement } from '../../src/utilities/qr.js'
import { HubClient, type HubClientState } from '../device-network-hub/lib/client.js'
import { attachSignalingToHub } from '../device-network-hub/lib/signaling.js'
import { runMessageHandler, type ChatEvent } from './protocols/message.js'
import { runFileHandler, type FileTransferResult } from './protocols/file.js'

export interface ExplorerRuntimeOptions {
  readonly stateDir: string
  readonly name: string
  readonly networkHost: string
  readonly networkPort: number
  readonly advertiseHosts: readonly string[]
  readonly mdns: boolean
  readonly relayAddresses?: readonly string[]
  readonly webrtc?: boolean
  readonly iceServers?: readonly { readonly urls: string; readonly username?: string; readonly credential?: string }[]
  readonly hubUrl?: string
}

export type ExplorerEvent = C.DNNetworkEvent | ChatEvent | FileTransferResult
export interface ExplorerRecord { readonly seq: number; readonly at: number; readonly event: ExplorerEvent }

export interface ExplorerRuntime {
  readonly runtime: C.DNRuntime
  readonly name: string
  readonly discovery: { readonly manual: true; readonly mdns: boolean }
  readonly records: readonly ExplorerRecord[]
  readonly chatChannels: ReadonlyMap<string, C.DNChannel>
  readonly signalingOutbox: readonly string[]
  readonly hubState: HubClientState | undefined
  readonly hubDeviceCount: number
  addPeer(text: string): Promise<{ id: C.DeviceId; created: boolean }>
  removePeer(id: C.DeviceId): void
  importSignaling(text: string): Promise<void>
  openChat(deviceId: C.DeviceId, options: C.DNChannelOptions): Promise<C.DNChannel>
  onFile(listener: (result: FileTransferResult) => void): void
  isLocallyTrusted(deviceId: C.DeviceId, publicKey: Uint8Array): boolean
  record(event: ExplorerEvent): void
  start(): Promise<void>
  stop(): Promise<void>
}

const MAX_RECORDS = 500
const MAX_OUTGOING_SIGNALING = 16
export const MESSAGE_PROTOCOL = '/example/message/1'
export const FILE_PROTOCOL = '/example/file/1'

export function createExplorerRuntime(options: ExplorerRuntimeOptions): ExplorerRuntime {
  const records: ExplorerRecord[] = []
  const signalingOutbox: string[] = []
  const chatChannels = new Map<string, C.DNChannel>()
  let sequence = 0
  let onFile: ((result: FileTransferResult) => void) | undefined

  const manual = new DNManualDiscoveryProvider(new DNFileManualDeviceStore(path.join(options.stateDir, 'devices.json')))
  const trust = new DNLocalTrustProvider(new DNFileTrustStore(path.join(options.stateDir, 'trust.json')))
  const signaling = new DNManualSignalingExchange()
  let networkStarted = false
  const network = createDeviceNetwork({
    identityStore: new DNFileIdentityStore(path.join(options.stateDir, 'identity.key')),
    manualDiscovery: manual,
    localTrust: trust,
  })
  network.registerDiscovery(manual)
  network.registerTrust(trust)
  const hubDevices = new Map<C.DeviceId, C.DNDeviceAdvertisement>()
  let hubDiscoveryContext: C.DNDiscoveryContext | undefined
  const publishHubDevices = (): void => {
    if (!hubDiscoveryContext) return
    for (const device of hubDevices.values()) hubDiscoveryContext.announce(device)
  }
  const hubDiscovery: C.DNDiscoveryProvider = {
    name: 'hub',
    start(context) {
      hubDiscoveryContext = context
      publishHubDevices()
    },
    stop() {
      hubDiscoveryContext = undefined
    },
  }
  const advertiseHosts = options.advertiseHosts.length > 0 ? options.advertiseHosts : ['127.0.0.1']
  network.registerTransport(new DNTcpTransportProvider({
    name: 'tcp', type: 'tcp', listen: { host: options.networkHost, port: options.networkPort },
    advertiseHosts, capabilities: { multiplex: true, dedicated: true }, maxPending: 64,
    dialTimeoutMs: 5_000, closeTimeoutMs: 5_000,
    allowDial(address) { return network.listDevices().some((device) => device.endpoints.some((endpoint) => endpoint.transport === 'tcp' && JSON.stringify(endpoint.address) === JSON.stringify(address))) },
  }))
  network.registerTransport(new DNRelayTransportProvider({
    name: 'relay', type: 'relay', capabilities: { multiplex: true, dedicated: true }, config: {}, relayAddresses: options.relayAddresses ?? [],
  }))
  if (options.webrtc !== false) network.registerTransport(new DNWebRTCTransportProvider({
    name: 'webrtc', type: 'webrtc', signaling, signalingName: 'manual', dialTimeoutMs: 20_000,
    ...(options.iceServers === undefined ? {} : { iceServers: [...options.iceServers] }),
  }))
  if (options.mdns) network.registerDiscovery(new DNMdnsDiscoveryProvider({ serviceName: options.name, ttlMs: 15_000, transport: 'tcp', host: advertiseHosts[0] }))

  let hub: HubClient | undefined
  if (options.hubUrl !== undefined) {
    hub = new HubClient({
      url: options.hubUrl,
      name: options.name,
      getEndpoints: () => networkStarted ? network.getLocalEndpoints() : [],
      // Hub registration provides discovery data. It does not grant local Trust.
      onDevices: (devices) => {
        const next = new Map(devices.map((device) => [device.id, device] as const))
        for (const deviceId of hubDevices.keys()) {
          if (!next.has(deviceId)) hubDiscoveryContext?.remove(deviceId)
        }
        hubDevices.clear()
        for (const [deviceId, device] of next) hubDevices.set(deviceId, device)
        publishHubDevices()
      },
      onDeliver: (text) => { void signaling.importMessage(text).catch(() => {}) },
    })
    network.registerDiscovery(hubDiscovery)
    network.registerTransport(hub)
    attachSignalingToHub(signaling, hub)
  }

  const record = (event: ExplorerEvent): void => {
    records.push({ seq: ++sequence, at: Date.now(), event })
    if (records.length > MAX_RECORDS) records.splice(0, records.length - MAX_RECORDS)
  }
  network.subscribe(record)
  network.subscribe((event) => {
    if (event.type === 'local-endpoints-updated') hub?.refresh()
  })
  signaling.onOutgoing((text) => {
    signalingOutbox.push(text)
    if (signalingOutbox.length > MAX_OUTGOING_SIGNALING) signalingOutbox.splice(0, signalingOutbox.length - MAX_OUTGOING_SIGNALING)
  })

  const serveChat = async (channel: C.DNChannel): Promise<void> => {
    chatChannels.set(channel.id, channel)
    try { await runMessageHandler(channel, record) } finally { chatChannels.delete(channel.id) }
  }
  network.handle(MESSAGE_PROTOCOL, serveChat)
  network.handle(FILE_PROTOCOL, async (channel) => {
    await runFileHandler(channel, path.join(options.stateDir, 'received'), (result) => { record(result); onFile?.(result) })
  })
  network.subscribe((event) => { if (event.type === 'channel-closed' && event.channel.protocol === MESSAGE_PROTOCOL) chatChannels.delete(event.channel.id) })

  return {
    runtime: network,
    name: options.name,
    discovery: { manual: true, mdns: options.mdns },
    records,
    chatChannels,
    signalingOutbox,
    get hubState() { return hub?.state },
    get hubDeviceCount() { return hubDevices.size },
    async addPeer(text) {
      const peer = parsePeerDescription(text)
      if (peer.publicKey === undefined) throw new Error('连接信息里没有公钥')
      const created = network.getDevice(peer.id) === undefined
      network.addDevice(peer)
      await network.trust(peer.id, peer.publicKey)
      return { id: peer.id, created }
    },
    removePeer(id) { network.removeDevice(id) },
    async importSignaling(text) { await signaling.importMessage(text) },
    async openChat(deviceId, channelOptions) {
      const channel = await network.openChannel(deviceId, MESSAGE_PROTOCOL, channelOptions)
      void serveChat(channel).catch(() => {})
      return channel
    },
    onFile(listener) { onFile = listener },
    isLocallyTrusted(deviceId, publicKey) { return trust.isTrusted(deviceId, publicKey) },
    record,
    async start() {
      await trust.init()
      await network.start()
      networkStarted = true
      hub?.refresh()
    },
    async stop() { await network.stop() },
  }
}

function parsePeerDescription(text: string): C.DNDeviceAdvertisement {
  const value = text.trim()
  if (value.length === 0) throw new Error('内容是空的')
  if (value.startsWith('dsh-device:v1:')) return decodeDeviceQr(value)
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { throw new Error('不是有效的连接信息') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('不是有效的连接信息')
  const record = parsed as Record<string, unknown>
  if (typeof record.id !== 'string' || !Array.isArray(record.endpoints)) throw new Error('连接信息缺少 id 或 endpoints')
  const publicKey = typeof record.publicKey === 'string' ? Uint8Array.from(Buffer.from(record.publicKey, 'base64url')) : undefined
  return validateDeviceAdvertisement({
    id: record.id,
    ...(publicKey === undefined ? {} : { publicKey }),
    endpoints: record.endpoints as C.DNDeviceEndpoint[],
    ...(typeof record.name === 'string' ? { name: record.name } : {}),
    ...(typeof record.expiresAt === 'number' ? { expiresAt: record.expiresAt } : {}),
  })
}
