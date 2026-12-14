import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'

import { createDeviceNetwork } from '../dist/index.js'
import {
  DNFileIdentityStore,
  DNFileManualDeviceStore,
  DNManualDiscoveryProvider,
  DNWebRTCTransportProvider,
} from '../dist/builtins/index.js'
import { DNManualSignalingExchange } from '../dist/utilities/index.js'

async function createRuntime(root, name, signaling) {
  const directory = path.join(root, name)
  await mkdir(directory)
  const manual = new DNManualDiscoveryProvider(new DNFileManualDeviceStore(path.join(directory, 'devices.json')))
  const network = createDeviceNetwork({ identityStore: new DNFileIdentityStore(path.join(directory, 'identity.key')), manualDiscovery: manual })
  network.registerDiscovery(manual)
  network.registerTrust({ name: `allow-${name}`, authorize: () => ({ kind: 'allow' }) })
  network.registerTransport(new DNWebRTCTransportProvider({
    name: `webrtc-${name}`,
    type: 'webrtc-test',
    signaling,
    dialTimeoutMs: 15_000,
    iceInterfaceAddresses: { udp4: '127.0.0.1' },
  }))
  await network.start()
  return network
}

test('WebRTC shared connection carries independent business channels in both directions', { timeout: 60_000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'devicenet-webrtc-multiplex-'))
  const signalingA = new DNManualSignalingExchange()
  const signalingB = new DNManualSignalingExchange()
  let offers = 0
  signalingA.onOutgoing((text) => { if (JSON.parse(text).type === 'offer') offers += 1; void signalingB.importMessage(text) })
  signalingB.onOutgoing((text) => { void signalingA.importMessage(text) })
  const a = await createRuntime(root, 'a', signalingA)
  const b = await createRuntime(root, 'b', signalingB)
  const protocolA = '/multiplex/a'
  const protocolB = '/multiplex/b'
  const inboundA = []
  const inboundB = []
  a.handle(protocolB, async (channel) => { inboundA.push(channel) })
  b.handle(protocolA, async (channel) => { inboundB.push(channel) })
  try {
    const describe = (network) => ({ id: network.localIdentity.id, publicKey: network.localIdentity.publicKey, endpoints: network.getLocalEndpoints() })
    a.addDevice(describe(b))
    b.addDevice(describe(a))

    const connection = await a.connect(b.localIdentity.id, { transport: 'webrtc-a', group: 'shared' })
    assert.equal(connection.usage, 'shared')
    assert.equal(offers, 1)
    await assert.rejects(a.openChannel(b.localIdentity.id, '/multiplex/unregistered', { transport: 'webrtc-a', connection: 'shared', group: 'shared' }), { code: 'PROTOCOL_UNSUPPORTED' })
    assert.equal(offers, 1)
    const outbound = await Promise.all(Array.from({ length: 10 }, (_, index) => a.openChannel(b.localIdentity.id, protocolA, { transport: 'webrtc-a', connection: 'shared', group: 'shared' })))
    assert.equal(new Set(outbound.map((channel) => channel.connectionId)).size, 1)
    assert.equal(offers, 1)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(inboundB.length, 10)

    const reverse = await b.openChannel(a.localIdentity.id, protocolB, { transport: 'webrtc-b', connection: 'shared', group: 'shared' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(inboundA.length, 1)
    assert.equal(reverse.connectionId, b.getConnections(a.localIdentity.id)[0].id)

    await outbound[0].write(new TextEncoder().encode('first'))
    assert.deepEqual(await inboundB[0].read(), new TextEncoder().encode('first'))
    await outbound[0].closeWrite()
    assert.equal(await inboundB[0].read(), null)
    await inboundB[0].closeWrite()
    await Promise.all([outbound[0].closed, inboundB[0].closed])
    await outbound[1].write(new TextEncoder().encode('still-open'))
    assert.deepEqual(await inboundB[1].read(), new TextEncoder().encode('still-open'))

    await Promise.all(outbound.slice(1).map((channel) => channel.close()))
    await reverse.close()
  } finally {
    await Promise.allSettled([a.stop(), b.stop()])
    await rm(root, { recursive: true, force: true })
  }
})
