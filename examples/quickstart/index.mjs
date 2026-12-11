import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startLocalDevice, describe, pairKnownDevice, exchangeHello } from './device.mjs'

const root = await mkdtemp(join(tmpdir(), 'devicenet-quickstart-'))
let a, b
try {
  a = await startLocalDevice({ directory: join(root, 'a'), name: 'A' })
  b = await startLocalDevice({ directory: join(root, 'b'), name: 'B' })
  assert.notEqual(a.localIdentity.id, b.localIdentity.id)
  // The test process owns both devices and obtains their identities directly.
  // Never infer authorization from untrusted discovery data in a real application.
  await pairKnownDevice(a, describe(b, 'B'), b.localIdentity.id)
  await pairKnownDevice(b, describe(a, 'A'), a.localIdentity.id)
  console.log('Paired two local test identities')
  const reply = await exchangeHello(a, b.localIdentity.id, 'Hello from A')
  assert.equal(reply, 'Hello from B')
  console.log('[A] Received:', reply)
  const reverse = await exchangeHello(b, a.localIdentity.id, 'Hello from B')
  assert.equal(reverse, 'Hello from A')
  console.log('[B] Received:', reverse)
  console.log('Both directions completed')
} finally {
  const results = await Promise.allSettled([a?.stop(), b?.stop()])
  await rm(root, { recursive: true, force: true })
  for (const result of results) if (result.status === 'rejected') console.error('Cleanup failed:', result.reason)
  if (results.some(result => result.status === 'rejected')) process.exitCode = 1
}
