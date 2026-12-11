import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startLocalDevice, describe, pairKnownDevice } from '../quickstart/device.mjs'

// A fixed-size local test fixture; real applications negotiate bounded metadata first.
const size = 1024 * 1024
const protocol = '/devicenet/example/file/1'
const root = await mkdtemp(join(tmpdir(), 'devicenet-file-'))
const source = join(root, 'source.bin')
const destination = join(root, 'received.bin')
let a, b, channel, timer
try {
  await writeFile(source, randomBytes(size), { mode: 0o600 })
  a = await startLocalDevice({ directory: join(root, 'a'), name: 'A' })
  b = await startLocalDevice({ directory: join(root, 'b'), name: 'B' })
  await pairKnownDevice(a, describe(b, 'B'), b.localIdentity.id)
  await pairKnownDevice(b, describe(a, 'A'), a.localIdentity.id)

  b.handle(protocol, async (incoming) => {
    const file = await open(destination, 'wx', 0o600)
    const hash = createHash('sha256')
    let received = 0
    try {
      for (;;) {
        const chunk = await incoming.read()
        if (chunk === null) break
        if (received + chunk.length > size) throw new Error('File size exceeds expected limit')
        let offset = 0
        while (offset < chunk.length) {
          const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset, null)
          if (bytesWritten === 0) throw new Error('Short disk write')
          offset += bytesWritten
        }
        received += chunk.length
        hash.update(chunk)
      }
      assert.equal(received, size)
    } finally {
      await file.close()
    }
    // Small business ACK on the reverse direction, delimited by its normal EOF.
    await incoming.write(new TextEncoder().encode(JSON.stringify({ received, sha256: hash.digest('hex') })))
    await incoming.closeWrite()
  })

  channel = await a.openChannel(b.localIdentity.id, protocol, { transport: 'tcp', connection: 'shared', timeoutMs: 10_000 })
  timer = setTimeout(() => channel.abort(new Error('Example file deadline exceeded')), 30_000)
  const hash = createHash('sha256')
  let sent = 0
  for await (const chunk of createReadStream(source, { highWaterMark: 64 * 1024 })) {
    await channel.write(chunk)
    hash.update(chunk)
    sent += chunk.length
  }
  await channel.closeWrite()
  const ackChunks = []
  let ackBytes = 0
  for (;;) {
    const chunk = await channel.read()
    if (chunk === null) break
    ackBytes += chunk.length
    if (ackBytes > 1024) throw new Error('ACK exceeds example limit')
    ackChunks.push(chunk)
  }
  const ack = JSON.parse(Buffer.concat(ackChunks).toString('utf8'))
  const sha256 = hash.digest('hex')
  assert.equal(sent, size)
  assert.equal(ack.received, sent)
  assert.equal(ack.sha256, sha256)
  // Verify the actually saved bytes too, rather than just the transmitted hash.
  const persisted = createHash('sha256')
  for await (const chunk of createReadStream(destination)) persisted.update(chunk)
  assert.equal(persisted.digest('hex'), sha256)
  console.log('Verified file transfer:', { sent, received: ack.received, sha256 })
} finally {
  clearTimeout(timer)
  await channel?.close().catch(() => {})
  const results = await Promise.allSettled([a?.stop(), b?.stop()])
  await rm(root, { recursive: true, force: true })
  if (results.some(result => result.status === 'rejected')) process.exitCode = 1
}
