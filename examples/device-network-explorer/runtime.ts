import { createLogger, errorCode } from '../../src/internal/logger.js'
const log = createLogger('example:explorer')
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
import { DNManualSignalingExchange, type DNSignalingExchange, type DNSignalingMessage } from '../../src/utilities/signaling/manual.js'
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

export interface ExplorerRecord {
  readonly seq: number
  readonly at: number
  readonly event: ExplorerEvent
}

export interface ExplorerSignalingMessage {
  readonly negotiationId: string
  readonly from: C.DeviceId
  readonly to: C.DeviceId
  readonly type: DNSignalingMessage['type']
  readonly expiresAt: number
  readonly at: number
  readonly text: string
}

export interface SignalingFailureEvent {
  readonly type: 'signaling-failed'
  readonly to: C.DeviceId
  readonly negotiationId: string
  readonly reason: string
}

export type ExplorerEvent = C.DNNetworkEvent | ChatEvent | FileTransferResult | SignalingFailureEvent

export interface ExplorerRuntime {
  readonly runtime: C.DNRuntime
  readonly name: string
  readonly discovery: { readonly manual: true; readonly mdns: boolean }
  readonly records: readonly ExplorerRecord[]
  readonly chatChannels: ReadonlyMap<string, C.DNChannel>
  readonly signalingOutbox: readonly ExplorerSignalingMessage[]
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
const MAX_OUTGOING_SIGNALING = 32
export const MESSAGE_PROTOCOL = '/example/message/1'
export const FILE_PROTOCOL = '/example/file/1'

export function createExplorerRuntime(options: ExplorerRuntimeOptions): ExplorerRuntime {
  if (options.hubUrl !== undefined && options.webrtc === false) {
    throw new Error('--hub requires WebRTC to be enabled because the Hub provides WebRTC signaling')
  }

  const records: ExplorerRecord[] = []
  const signalingOutbox: ExplorerSignalingMessage[] = []
  const chatChannels = new Map<string, C.DNChannel>()
  let sequence = 0
  let onFile: ((result: FileTransferResult) => void) | undefined

  const record = (event: ExplorerEvent): void => {
    records.push({ seq: ++sequence, at: Date.now(), event })
    if (records.length > MAX_RECORDS) records.splice(0, records.length - MAX_RECORDS)
  }

  const recordSignalingFailure = (text: string, error: unknown): void => {
    let to = '' as C.DeviceId
    let negotiationId = ''
    try {
      const value = JSON.parse(text) as Record<string, unknown>
      if (typeof value.to === 'string') to = value.to
      if (typeof value.negotiationId === 'string') negotiationId = value.negotiationId
    } catch { /* malformed signaling is already reported by the importer */ }
    record({ type: 'signaling-failed', to, negotiationId, reason: error instanceof Error ? error.message : String(error) })
  }

  const manual = new DNManualDiscoveryProvider(new DNFileManualDeviceStore(path.join(options.stateDir, 'devices.json')))
  const trust = new DNLocalTrustProvider(new DNFileTrustStore(path.join(options.stateDir, 'trust.json')))
  const manualSignaling = new DNManualSignalingExchange()
  const network = createDeviceNetwork({
    identityStore: new DNFileIdentityStore(path.join(options.stateDir, 'identity.key')),
    manualDiscovery: manual,
    localTrust: trust,
  })

  network.registerDiscovery(manual)
  network.registerTrust(trust)

  let hub: HubClient | undefined
  let signaling: DNSignalingExchange = manualSignaling
  if (options.hubUrl !== undefined) {
    hub = new HubClient({
      url: options.hubUrl,
      name: options.name,
      onDeliver: (text) => {
        void manualSignaling.importMessage(text).catch((error) => recordSignalingFailure(text, error))
      },
      onUndelivered: (to, negotiationId, reason) => {
        record({ type: 'signaling-failed', to, negotiationId, reason })
      },
    })
    network.registerDiscovery(hub)
    signaling = {
      configure(localIdentity, localKey) {
        manualSignaling.configure?.(localIdentity, localKey)
        hub?.configure(localIdentity, localKey)
      },
      send: (message, signal) => manualSignaling.send(message, signal),
      subscribe: (handler) => manualSignaling.subscribe(handler),
    }
    attachSignalingToHub(manualSignaling, hub)
  }

  const advertiseHosts = options.advertiseHosts.length > 0 ? options.advertiseHosts : ['127.0.0.1']
  network.registerTransport(new DNTcpTransportProvider({
    name: 'tcp',
    type: 'tcp',
    listen: { host: options.networkHost, port: options.networkPort },
    advertiseHosts,
    capabilities: { multiplex: true, dedicated: true },
    maxPending: 64,
    dialTimeoutMs: 5_000,
    closeTimeoutMs: 5_000,
    allowDial(address) {
      return network.listDevices().some((device) =>
        device.endpoints.some((endpoint) => endpoint.transport === 'tcp' && JSON.stringify(endpoint.address) === JSON.stringify(address)))
    },
  }))
  network.registerTransport(new DNRelayTransportProvider({
    name: 'relay',
    type: 'relay',
    capabilities: { multiplex: true, dedicated: true },
    config: {},
    relayAddresses: options.relayAddresses ?? [],
  }))
  if (options.webrtc !== false) {
    network.registerTransport(new DNWebRTCTransportProvider({
      name: 'webrtc',
      type: 'webrtc',
      signaling,
      signalingName: hub ? 'hub' : 'manual',
      dialTimeoutMs: 20_000,
      ...(options.iceServers === undefined ? {} : { iceServers: [...options.iceServers] }),
    }))
  }
  if (options.mdns) {
    network.registerDiscovery(new DNMdnsDiscoveryProvider({
      serviceName: options.name,
      ttlMs: 15_000,
      transport: 'tcp',
      host: advertiseHosts[0],
    }))
  }

  network.subscribe(record)
  manualSignaling.onOutgoing((text) => {
    let message: DNSignalingMessage
    try { message = JSON.parse(text) as DNSignalingMessage } catch { return }
    const entry: ExplorerSignalingMessage = {
      negotiationId: message.negotiationId,
      from: message.from,
      to: message.to,
      type: message.type,
      expiresAt: message.expiresAt,
      at: Date.now(),
      text,
    }
    const previous = signalingOutbox.findIndex((item) => item.negotiationId === entry.negotiationId && item.type === entry.type)
    if (previous >= 0) signalingOutbox.splice(previous, 1)
    signalingOutbox.push(entry)
    const now = Date.now()
    for (let index = signalingOutbox.length - 1; index >= 0; index--) {
      if (signalingOutbox[index]!.expiresAt <= now) signalingOutbox.splice(index, 1)
    }
    if (signalingOutbox.length > MAX_OUTGOING_SIGNALING) signalingOutbox.splice(0, signalingOutbox.length - MAX_OUTGOING_SIGNALING)
  })

  const serveChat = async (channel: C.DNChannel): Promise<void> => {
    chatChannels.set(channel.id, channel)
    try {
      await runMessageHandler(channel, record)
    } catch (error) {
      channel.abort(error instanceof Error ? error : new Error(String(error)))
    } finally {
      chatChannels.delete(channel.id)
    }
  }

  network.handle(MESSAGE_PROTOCOL, serveChat)
  network.handle(FILE_PROTOCOL, async (channel) => {
    await runFileHandler(channel, path.join(options.stateDir, 'received'), (result) => {
      record(result)
      onFile?.(result)
    })
  })
  network.subscribe((event) => {
    if (event.type === 'channel-closed' && event.channel.protocol === MESSAGE_PROTOCOL) chatChannels.delete(event.channel.id)
  })

  return {
    runtime: network,
    name: options.name,
    discovery: { manual: true, mdns: options.mdns },
    records,
    chatChannels,
    signalingOutbox,
    get hubState() { return hub?.state },
    get hubDeviceCount() { return hub?.deviceCount ?? 0 },
    async addPeer(text) {
      const peer = parsePeerDescription(text)
      if (peer.publicKey === undefined) throw new Error('Device description does not contain a public key')
      const created = network.getDevice(peer.id) === undefined
      network.addDevice(peer)
      await network.trust(peer.id, peer.publicKey)
      return { id: peer.id, created }
    },
    removePeer(id) { network.removeDevice(id) },
    async importSignaling(text) { await manualSignaling.importMessage(text) },
    async openChat(deviceId, channelOptions) {
      const channel = await network.openChannel(deviceId, MESSAGE_PROTOCOL, channelOptions)
      void serveChat(channel)
      return channel
    },
    onFile(listener) { onFile = listener },
    isLocallyTrusted(deviceId, publicKey) { return trust.isTrusted(deviceId, publicKey) },
    record,
    async start() {
      log.info('explorer.start')
      await trust.init()
      await network.start()
    },
    async stop() {
      log.info('explorer.stop')
      await network.stop()
    },
  }
}

function parsePeerDescription(text: string): C.DNDeviceAdvertisement {
  const value = text.trim()
  if (value.length === 0) throw new Error('Device description is empty')
  if (value.startsWith('dsh-device:v1:')) return decodeDeviceQr(value)

  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { throw new Error('Device description is not valid JSON') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Device description must be a JSON object')
  const record = parsed as Record<string, unknown>
  if (typeof record.id !== 'string' || !Array.isArray(record.endpoints)) throw new Error('Device description is missing id or endpoints')
  const publicKey = typeof record.publicKey === 'string'
    ? Uint8Array.from(Buffer.from(record.publicKey, 'base64url'))
    : undefined

  return validateDeviceAdvertisement({
    id: record.id,
    ...(publicKey === undefined ? {} : { publicKey }),
    endpoints: record.endpoints as C.DNDeviceEndpoint[],
    ...(typeof record.name === 'string' ? { name: record.name } : {}),
    ...(typeof record.expiresAt === 'number' ? { expiresAt: record.expiresAt } : {}),
  })
}
