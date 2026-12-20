import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'

// This file is executed by verify-package in a fresh, independent consumer
// directory. A direct run in the repository could resolve the source package
// itself and would not prove that npm pack produced a usable package.
const packageName = process.env.DEVICENET_TEST_PACKAGE
assert(packageName, 'Use npm run verify:package')

test('Core import is independent of concrete networking libraries', async () => {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (/^(?:libp2p(?:\/|$)|@libp2p\/|@multiformats\/multiaddr(?:\/|$)|werift(?:\/|$)|bonjour-service(?:\/|$))/.test(specifier)) {
        throw new Error('Unexpected network dependency in Core: ' + specifier)
      }
      return nextResolve(specifier, context)
    },
  })
  try {
    const core = await import(packageName)
    assert.equal(typeof core.createDeviceNetwork, 'function')
    assert.equal(typeof core.createMessageChannel, 'function')
    assert.equal(typeof core.DNError, 'function')
    assert.equal(new core.DNError('CHANNEL_CLOSED', 'test').name, 'DNError')
    assert.equal('NetworkError' in core, false)
  } finally {
    hooks.deregister()
  }
  await assert.rejects(import(packageName + '/dist/internal/runtime.js'),
    { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
})

test('installed SDK performs authenticated TCP communication', { timeout: 60_000 }, async () => {
  const { createDeviceNetwork, createMessageChannel, textCodec } = await import(packageName)
  const {
    DNFileIdentityStore, DNFileManualDeviceStore, DNFileTrustStore,
    DNManualDiscoveryProvider, DNLocalTrustProvider, DNTcpTransportProvider,
    DNMdnsDiscoveryProvider, DNRelayTransportProvider, DNWebRTCTransportProvider,
  } = await import(packageName + '/builtins')
  const { DNManualSignalingExchange, encodeDeviceQr, decodeDeviceQr } = await import(packageName + '/utilities')
  for (const exported of [DNMdnsDiscoveryProvider, DNRelayTransportProvider, DNWebRTCTransportProvider, DNManualSignalingExchange]) {
    assert.equal(typeof exported, 'function')
  }

  const directory = await mkdtemp(path.join(tmpdir(), 'devicenet-tcp-'))
  const runtimes = []
  async function createDevice(name) {
    const dir = path.join(directory, name)
    await mkdir(dir)
    const manual = new DNManualDiscoveryProvider(new DNFileManualDeviceStore(path.join(dir, 'devices.json')))
    const localTrust = new DNLocalTrustProvider(new DNFileTrustStore(path.join(dir, 'trust.json')))
    await localTrust.init()
    const network = createDeviceNetwork({
      identityStore: new DNFileIdentityStore(path.join(dir, 'identity.key')),
      manualDiscovery: manual, localTrust,
    })
    runtimes.push(network)
    network.registerDiscovery(manual)
    network.registerTrust(localTrust)
    network.registerTransport(new DNTcpTransportProvider({
      name: 'tcp', type: 'tcp',
      listen: { host: '127.0.0.1', port: 0 }, advertiseHosts: ['127.0.0.1'],
      capabilities: { multiplex: true, dedicated: true },
      maxPending: 16, dialTimeoutMs: 5_000, closeTimeoutMs: 2_000,
      allowDial: address => address.host === '127.0.0.1',
    }))
    await network.start()
    assert(network.getLocalEndpoints().length > 0, 'No published TCP endpoint')
    return network
  }
  function describe(network) {
    return decodeDeviceQr(encodeDeviceQr(
      network.localIdentity, network.getLocalEndpoints(), Date.now() + 60_000,
    ))
  }

  try {
    const a = await createDevice('a')
    const b = await createDevice('b')
    assert.notEqual(a.localIdentity.id, b.localIdentity.id)
    a.addDevice(describe(b))
    b.addDevice(describe(a))
    let admitted = 0
    const protocol = '/test/package/1'
    b.handle(protocol, async (channel, context) => {
      assert.equal(context.peer.id, a.localIdentity.id)
      admitted++
      const messages = createMessageChannel(channel, textCodec)
      for (;;) {
        const result = await messages.receive()
        if (result.done) break
        await messages.send('echo:' + result.value)
      }
      await messages.closeWrite()
    })

    // A valid public key is not a grant. The receiving peer has not trusted A.
    await a.trust(b.localIdentity.id, b.localIdentity.publicKey)
    await assert.rejects(a.openChannel(b.localIdentity.id, protocol, { transport: 'tcp', timeoutMs: 5_000 }),
      { code: 'TRUST_DENIED' })
    assert.equal(admitted, 0)
    // A mismatching identity/public-key pair must be rejected by DNLocalTrust.
    await assert.rejects(b.trust(a.localIdentity.id, b.localIdentity.publicKey), { code: 'IDENTITY_MISMATCH' })
    await b.trust(a.localIdentity.id, a.localIdentity.publicKey)

    const first = await a.openChannel(b.localIdentity.id, protocol, { connection: 'shared', transport: 'tcp' })
    const second = await a.openChannel(b.localIdentity.id, protocol, { connection: 'shared', transport: 'tcp' })
    assert(first.connectionId)
    assert.equal(first.connectionId, second.connectionId)
    for (const [channel, payload] of [[first, 'hello'], [second, 'world']]) {
      try {
        const messages = createMessageChannel(channel, textCodec)
        await messages.send(payload)
        assert.deepEqual(await messages.receive(), { done: false, value: 'echo:' + payload })
        await messages.closeWrite()
        assert.equal((await messages.receive()).done, true)
      } finally {
        await channel.close()
      }
    }
    assert.equal(admitted, 2)
    await a.disconnect(b.localIdentity.id)
  } finally {
    const results = await Promise.allSettled(runtimes.map(runtime => runtime.stop()))
    await rm(directory, { recursive: true, force: true })
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }
})

test('reconnect option restores a shared connection after the carrier closes', { timeout: 60_000 }, async () => {
  const { createDeviceNetwork } = await import(packageName)
  const { DNFileIdentityStore, DNFileManualDeviceStore, DNFileTrustStore, DNManualDiscoveryProvider, DNLocalTrustProvider, DNTcpTransportProvider } = await import(packageName + '/builtins')
  const root = await mkdtemp(path.join(tmpdir(), 'devicenet-reconnect-'))
  const runtimes = []
  async function createDevice(name) {
    const dir = path.join(root, name)
    await mkdir(dir)
    const manual = new DNManualDiscoveryProvider(new DNFileManualDeviceStore(path.join(dir, 'devices.json')))
    const localTrust = new DNLocalTrustProvider(new DNFileTrustStore(path.join(dir, 'trust.json')))
    await localTrust.init()
    const network = createDeviceNetwork({
      identityStore: new DNFileIdentityStore(path.join(dir, 'identity.key')),
      manualDiscovery: manual,
      localTrust,
      reconnect: { enabled: true, initialDelayMs: 50, maxDelayMs: 200 },
      groups: { default: { transportOrder: ['tcp-a', 'tcp-b'] } },
    })
    runtimes.push(network)
    network.registerDiscovery(manual)
    network.registerTrust(localTrust)
    network.registerTransport(new DNTcpTransportProvider({
      name: name === 'a' ? 'tcp-a' : 'tcp-b', type: 'tcp',
      listen: { host: '127.0.0.1', port: 0 }, advertiseHosts: ['127.0.0.1'],
      capabilities: { multiplex: true, dedicated: true }, maxPending: 16,
      dialTimeoutMs: 5_000, closeTimeoutMs: 2_000, allowDial: address => address.host === '127.0.0.1',
    }))
    await network.start()
    return network
  }
  try {
    const a = await createDevice('a')
    const b = await createDevice('b')
    const describe = (network) => ({ id: network.localIdentity.id, publicKey: network.localIdentity.publicKey, endpoints: network.getLocalEndpoints() })
    a.addDevice(describe(b))
    b.addDevice(describe(a))
    await a.trust(b.localIdentity.id, b.localIdentity.publicKey)
    await b.trust(a.localIdentity.id, a.localIdentity.publicKey)
    const opened = []
    const closed = []
    const off = a.subscribe((event) => {
      if (event.type === 'connection-opened') opened.push(event.connection)
      if (event.type === 'connection-closed') closed.push(event.connection)
    })
    try {
      const first = await a.connect(b.localIdentity.id, { timeoutMs: 5_000 })
      assert.equal(first.transport, 'tcp-a')
      await b.disconnect(a.localIdentity.id)
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline && opened.length < 2) await new Promise(resolve => setTimeout(resolve, 50))
      assert.ok(closed.length >= 1, 'The original connection did not close')
      assert.ok(opened.length >= 2, 'The shared connection was not restored')
      assert.equal(opened.at(-1).transport, 'tcp-a')
    } finally {
      off()
    }
  } finally {
    const results = await Promise.allSettled(runtimes.map(runtime => runtime.stop()))
    await rm(root, { recursive: true, force: true })
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }
})

test('route order falls back to the next transport provider after a dial failure', { timeout: 60_000 }, async () => {
  const { createDeviceNetwork } = await import(packageName)
  const { DNFileIdentityStore, DNFileManualDeviceStore, DNFileTrustStore, DNManualDiscoveryProvider, DNLocalTrustProvider, DNTcpTransportProvider } = await import(packageName + '/builtins')
  const root = await mkdtemp(path.join(tmpdir(), 'devicenet-route-'))
  const runtimes = []
  async function createDevice(name, providers, groups) {
    const dir = path.join(root, name)
    await mkdir(dir)
    const manual = new DNManualDiscoveryProvider(new DNFileManualDeviceStore(path.join(dir, 'devices.json')))
    const localTrust = new DNLocalTrustProvider(new DNFileTrustStore(path.join(dir, 'trust.json')))
    await localTrust.init()
    const network = createDeviceNetwork({
      identityStore: new DNFileIdentityStore(path.join(dir, 'identity.key')),
      manualDiscovery: manual,
      localTrust,
      groups,
    })
    runtimes.push(network)
    network.registerDiscovery(manual)
    network.registerTrust(localTrust)
    for (const provider of providers) network.registerTransport(provider)
    await network.start()
    return network
  }
  const tcpOptions = (name, extra = {}) => new DNTcpTransportProvider({
    name,
    type: 'tcp',
    listen: { host: '127.0.0.1', port: 0 },
    advertiseHosts: ['127.0.0.1'],
    capabilities: { multiplex: true, dedicated: true },
    maxPending: 16,
    dialTimeoutMs: 5_000,
    closeTimeoutMs: 2_000,
    allowDial: address => address.host === '127.0.0.1',
    ...extra,
  })
  try {
    const a = await createDevice('a', [
      tcpOptions('tcp-primary', {
        allowEndpoint: () => true,
        endpointToMultiaddr: () => { throw new Error('primary route intentionally failed') },
      }),
      tcpOptions('tcp-fallback'),
    ], { default: { transportOrder: ['tcp-primary', 'tcp-fallback'] } })
    const b = await createDevice('b', [tcpOptions('tcp-remote')], { default: { transportOrder: ['tcp-remote'] } })
    const describe = (network) => ({ id: network.localIdentity.id, publicKey: network.localIdentity.publicKey, endpoints: network.getLocalEndpoints() })
    a.addDevice(describe(b))
    b.addDevice(describe(a))
    await a.trust(b.localIdentity.id, b.localIdentity.publicKey)
    await b.trust(a.localIdentity.id, a.localIdentity.publicKey)
    const connection = await a.connect(b.localIdentity.id, { timeoutMs: 10_000 })
    assert.equal(connection.transport, 'tcp-fallback')
  } finally {
    const results = await Promise.allSettled(runtimes.map(runtime => runtime.stop()))
    await rm(root, { recursive: true, force: true })
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }
})
