import { createInterface } from 'node:readline/promises'
import { isIPv4 } from 'node:net'
import { encodeDeviceQr, decodeDeviceQr } from '../../dist/utilities/index.js'
import { startLocalDevice, pairKnownDevice, exchangeHello } from './device.mjs'

const [directory, portText, host = '127.0.0.1', peerHost = '127.0.0.1'] = process.argv.slice(2)
const port = Number(portText)
if (!directory || !Number.isInteger(port) || port < 1 || port > 65535 || !isIPv4(host) || !isIPv4(peerHost) || host === '0.0.0.0' || peerHost === '0.0.0.0') {
  throw new Error('Usage: node examples/quickstart/peer.mjs <dataDir> <port> [host] [peerHost]')
}
const rl = createInterface({ input: process.stdin, output: process.stdout })
const controller = new AbortController()
rl.on('SIGINT', () => controller.abort())
rl.on('close', () => controller.abort())
let network
try {
  network = await startLocalDevice({ directory, name: `Device:${port}`, host, port, peerHost })
  console.log('Local fingerprint:', network.localIdentity.id)
  console.log('Public device description:')
  console.log(encodeDeviceQr(network.localIdentity, network.getLocalEndpoints(), Date.now() + 30 * 60_000))
  const peer = decodeDeviceQr((await rl.question('Paste remote description: ', { signal: controller.signal })).trim())
  console.log('Remote fingerprint:', peer.id)
  const fingerprint = (await rl.question('Enter the full fingerprint verified via a trusted channel: ', { signal: controller.signal })).trim()
  if (peer.id === network.localIdentity.id) throw new Error('Cannot pair with this device itself')
  await pairKnownDevice(network, peer, fingerprint)
  console.log('Local trust saved. Wait for the other device to finish pairing, then send a message. /quit exits.')
  while (!controller.signal.aborted) {
    const text = await rl.question('> ', { signal: controller.signal })
    if (text === '/quit') break
    if (!text) continue
    try { console.log('Reply:', await exchangeHello(network, peer.id, text)) }
    catch (error) { console.error('Communication failed:', error.code ?? error.message) }
  }
} catch (error) {
  if (!controller.signal.aborted) throw error
} finally {
  rl.close()
  await network?.stop()
}
