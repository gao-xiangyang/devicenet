import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { createHubRegistry } from '../.examples-dist/examples/device-network-hub/lib/registry.js'
import { HubClient } from '../.examples-dist/examples/device-network-hub/lib/client.js'

function makeIdentity() {
  const pair = generateKeyPairSync('ed25519')
  const der = pair.publicKey.export({ format: 'der', type: 'spki' })
  const publicKey = Uint8Array.from(der.subarray(der.length - 32))
  const id = createHash('sha256').update(publicKey).digest('hex')
  return {
    identity: { id, publicKey },
    key: { sign: async (data) => Uint8Array.from(sign(null, Buffer.from(data), pair.privateKey)) },
  }
}

function makeDiscoveryContext(identity, initialPort) {
  const controller = new AbortController()
  const devices = new Map()
  let endpoints = [{ transport: 'tcp', address: { host: '127.0.0.1', port: initialPort } }]
  const listeners = new Set()
  return {
    devices,
    context: {
      signal: controller.signal,
      localIdentity: identity,
      getLocalEndpoints: () => endpoints,
      onLocalEndpointsChanged(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      announce(device) { devices.set(device.id, device) },
      remove(id) { devices.delete(id) },
    },
    update(port) {
      endpoints = [{ transport: 'tcp', address: { host: '127.0.0.1', port } }]
      for (const listener of [...listeners]) listener()
    },
  }
}

async function waitFor(predicate, message, timeoutMs = 6_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.ok(predicate(), message)
}

test('test Hub registers devices, updates endpoints, relays signed signaling and reports offline targets', async (t) => {
  assert.equal(typeof WebSocket, 'function', 'Node.js WebSocket client is required')

  const registry = createHubRegistry({ heartbeatIntervalMs: 1_000, idleTimeoutMs: 5_000 })
  const server = createServer()
  server.on('upgrade', (request, socket, head) => registry.handleUpgrade(request, socket, head))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = `ws://127.0.0.1:${address.port}`

  const a = makeIdentity()
  const b = makeIdentity()
  const contextA = makeDiscoveryContext(a.identity, 19001)
  const contextB = makeDiscoveryContext(b.identity, 19002)
  const deliveredA = []
  const deliveredB = []
  const failuresA = []

  const clientA = new HubClient({
    url,
    name: 'device-a',
    onDeliver: (message) => deliveredA.push(message),
    onUndelivered: (...args) => failuresA.push(args),
    initialBackoffMs: 50,
    maxBackoffMs: 200,
  })
  const clientB = new HubClient({
    url,
    name: 'device-b',
    onDeliver: (message) => deliveredB.push(message),
    initialBackoffMs: 50,
    maxBackoffMs: 200,
  })

  t.after(async () => {
    await Promise.all([clientA.stop(), clientB.stop()])
    registry.close()
    await new Promise((resolve) => server.close(resolve))
  })

  clientA.configure(a.identity, a.key)
  clientB.configure(b.identity, b.key)
  clientA.start(contextA.context)
  clientB.start(contextB.context)

  await waitFor(() => clientA.state === 'online' && clientB.state === 'online', 'both Hub clients should register')
  await waitFor(() => contextA.devices.has(b.identity.id) && contextB.devices.has(a.identity.id), 'both devices should discover one another')

  const updatedPort = 19101
  contextA.update(updatedPort)
  await waitFor(
    () => contextB.devices.get(a.identity.id)?.endpoints?.[0]?.address?.port === updatedPort,
    'endpoint refresh should update the existing Hub session without disconnecting it',
  )

  const signaling = JSON.stringify({
    version: 1,
    negotiationId: 'hub-integration-test',
    from: a.identity.id,
    to: b.identity.id,
    type: 'offer',
    payload: { type: 'offer', sdp: 'test-sdp' },
    expiresAt: Date.now() + 10_000,
    publicKey: Buffer.from(a.identity.publicKey).toString('base64url'),
    signature: Buffer.alloc(64, 7).toString('base64url'),
  })
  assert.equal(clientA.forward(b.identity.id, signaling), true)
  await waitFor(() => deliveredB.length === 1, 'the Hub should deliver signaling to the target device')
  assert.equal(deliveredB[0], signaling)

  await clientB.stop()
  await waitFor(() => !contextA.devices.has(b.identity.id), 'the Hub should broadcast device departure')
  assert.equal(clientA.forward(b.identity.id, signaling), true)
  await waitFor(() => failuresA.length === 1, 'the Hub should report an offline signaling target')
  assert.equal(failuresA[0][0], b.identity.id)
  assert.equal(failuresA[0][1], 'hub-integration-test')
})
