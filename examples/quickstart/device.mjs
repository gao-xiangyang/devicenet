import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createDeviceNetwork, createMessageChannel, textCodec } from '../../dist/index.js'
import { FileIdentityStore, FileManualDeviceStore, FileTrustStore,
  ManualDiscoveryProvider, LocalTrustProvider, TcpTransportProvider } from '../../dist/builtins/index.js'

export const protocol = '/devicenet/example/hello/1'

// Example composition root, not an extra SDK API.
export async function startLocalDevice({ directory, name, host = '127.0.0.1', port = 0, peerHost = '127.0.0.1' }) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const manual = new ManualDiscoveryProvider(new FileManualDeviceStore(join(directory, 'devices.json')))
  const localTrust = new LocalTrustProvider(new FileTrustStore(join(directory, 'trust.json')))
  await localTrust.init()
  const network = createDeviceNetwork({
    identityStore: new FileIdentityStore(join(directory, 'identity.key')),
    manualDiscovery: manual,
    localTrust,
  })
  network.registerDiscovery(manual)
  network.registerTrust(localTrust)
  network.registerTransport(new TcpTransportProvider({
    name: 'tcp', type: 'tcp',
    listen: { host, port }, advertiseHosts: [host],
    capabilities: { multiplex: true, dedicated: true },
    maxPending: 16, dialTimeoutMs: 10_000, closeTimeoutMs: 5_000,
    allowDial: address => address.host === peerHost,
  }))
  // Both devices support the same request/reply business protocol.
  network.handle(protocol, async (channel) => {
    const messages = createMessageChannel(channel, textCodec)
    const incoming = await messages.receive()
    if (incoming.done) return
    console.log(`[${name}] Received: ${incoming.value}`)
    // Wait for the sender's normal EOF before replying; this exercises half-close.
    const end = await messages.receive()
    if (!end.done) throw new Error('Expected one request per example channel')
    await messages.send(`Hello from ${name}`)
    await messages.closeWrite()
  })
  try {
    await network.start()
    if (network.getLocalEndpoints().length === 0) throw new Error('TCP did not publish an endpoint')
    return network
  } catch (error) {
    await network.stop().catch(() => {})
    throw error
  }
}

export function describe(network, name) {
  return { ...network.localIdentity, name, endpoints: network.getLocalEndpoints() }
}

export async function pairKnownDevice(network, description, verifiedFingerprint) {
  if (!description.publicKey || description.id !== verifiedFingerprint) throw new Error('Fingerprint not confirmed')
  network.addDevice(description)
  await network.trust(description.id, description.publicKey)
}

export async function exchangeHello(network, deviceId, content) {
  const channel = await network.openChannel(deviceId, protocol, { transport: 'tcp', timeoutMs: 10_000 })
  // The example uses one optional message codec; production business may use raw Channel.
  const messages = createMessageChannel(channel, textCodec)
  const timer = setTimeout(() => channel.abort(new Error('Example response deadline exceeded')), 15_000)
  try {
    await messages.send(content)
    await messages.closeWrite()
    const reply = await messages.receive()
    if (reply.done) throw new Error('Peer closed without a reply')
    if (!(await messages.receive()).done) throw new Error('Expected one reply')
    return reply.value
  } finally {
    clearTimeout(timer)
    await channel.close()
  }
}
