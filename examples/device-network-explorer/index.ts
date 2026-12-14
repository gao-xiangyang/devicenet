import { mkdir } from 'node:fs/promises'
import { hostname, userInfo } from 'node:os'
import path from 'node:path'
import { listAdvertiseHosts } from '../advertise.js'
import { createExplorerRuntime } from './runtime.js'
import { startExplorerServer } from './http.js'

const args = process.argv.slice(2)
const option = (name: string): string | undefined => args.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const stateDir = option('state') ?? path.resolve('.device-network-explorer')
const legacyHost = option('host')
const legacyPort = option('port')
const networkHost = option('network-host') ?? '0.0.0.0'
const networkPort = Number(option('network-port') ?? 18_888)
const webHost = option('web-host') ?? legacyHost ?? '127.0.0.1'
const webPort = Number(option('web-port') ?? legacyPort ?? 18_889)
const explicitHost = option('advertise-host')
const advertiseHosts = explicitHost !== undefined ? [explicitHost]
  : networkHost === '0.0.0.0' || networkHost === '::' ? listAdvertiseHosts() : [networkHost]
const mdns = !args.includes('--no-mdns')
const webrtc = !args.includes('--no-webrtc')
const hubUrl = option('hub')
const name = option('name') ?? `${userInfo().username}@${hostname()}`
const relayAddresses = (option('relay') ?? '').split(',').map((item) => item.trim()).filter((item) => item.length > 0)
const iceServers: Array<{ urls: string; username?: string; credential?: string }> = []
for (const value of args.filter((item) => item.startsWith('--ice-server='))) {
  const urls = value.slice('--ice-server='.length)
  if (urls.length > 0) iceServers.push({ urls })
}
for (const value of args.filter((item) => item.startsWith('--turn='))) {
  const [urls, username, credential] = value.slice('--turn='.length).split('|')
  if (urls && username !== undefined && credential !== undefined) iceServers.push({ urls, username, credential })
}

async function main(): Promise<void> {
  await mkdir(stateDir, { recursive: true })
  const explorer = createExplorerRuntime({ stateDir, name, networkHost, networkPort, advertiseHosts, mdns, relayAddresses, webrtc, iceServers, hubUrl })
  await explorer.start()
  const server = await startExplorerServer(explorer, { host: webHost, port: webPort, stateDir })
  console.log(`Device Network Explorer  http://${webHost}:${server.port}`)
  console.log(`本机设备 ${explorer.runtime.localIdentity.id}`)
  let stopping = false
  const stop = async (): Promise<void> => {
    if (stopping) return
    stopping = true
    await server.close().catch(() => {})
    await explorer.stop().catch(() => {})
  }
  process.once('SIGINT', () => { void stop().finally(() => process.exit(0)) })
  process.once('SIGTERM', () => { void stop().finally(() => process.exit(0)) })
}

void main().catch((error) => { console.error(error); process.exitCode = 1 })
