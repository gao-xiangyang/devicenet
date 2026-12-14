import { mkdir } from 'node:fs/promises'
import { hostname, userInfo } from 'node:os'
import path from 'node:path'
import { listAdvertiseHosts } from '../advertise.js'
import { createExplorerRuntime } from './runtime.js'
import { startExplorerServer } from './http.js'

const args = process.argv.slice(2)
const option = (name: string): string | undefined => args.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3)

function parsePort(value: string | undefined, fallback: number, label: string): number {
  const port = value === undefined ? fallback : Number(value)
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) throw new TypeError(`${label} must be an integer between 0 and 65535`)
  return port
}

function printHelp(): void {
  console.log(`DeviceNet Explorer

Options:
  --state=<path>              Local state directory
  --name=<name>               Device display name
  --network-host=<host>       Local transport bind address (default 0.0.0.0)
  --network-port=<port>       TCP listen port (default 18888; 0 selects an ephemeral port)
  --advertise-host=<address>  Explicit address to publish; repeatable
  --web-host=<host>           Local UI bind address (loopback only; default 127.0.0.1)
  --web-port=<port>           UI port (default 18889)
  --hub=<ws-url>              Test Hub for discovery and WebRTC signaling
  --relay=<multiaddr,...>     libp2p Circuit Relay addresses
  --ice-server=<url>          STUN URL; repeatable
  --turn=<url|user|secret>    TURN URL and temporary credential; repeatable
  --no-mdns                   Disable local mDNS discovery
  --no-webrtc                 Disable WebRTC
`)
}

if (args.includes('--help') || args.includes('-h')) {
  printHelp()
} else {
  const stateDir = option('state') ?? path.resolve('.device-network-explorer')
  const networkHost = option('network-host') ?? '0.0.0.0'
  const networkPort = parsePort(option('network-port') ?? option('port'), 18_888, 'network-port')
  const webHost = option('web-host') ?? option('host') ?? '127.0.0.1'
  const webPort = parsePort(option('web-port'), 18_889, 'web-port')
  const explicitHosts = args.filter((value) => value.startsWith('--advertise-host=')).map((value) => value.slice('--advertise-host='.length)).filter(Boolean)
  const advertiseHosts = explicitHosts.length > 0 ? explicitHosts
    : networkHost === '0.0.0.0' || networkHost === '::' ? listAdvertiseHosts() : [networkHost]
  const mdns = !args.includes('--no-mdns')
  const webrtc = !args.includes('--no-webrtc')
  const hubUrl = option('hub')
  const name = option('name') ?? `${userInfo().username}@${hostname()}`
  const relayAddresses = (option('relay') ?? '').split(',').map((item) => item.trim()).filter((item) => item.length > 0)
  const iceServers: Array<{ urls: string; username?: string; credential?: string }> = []

  for (const value of args.filter((item) => item.startsWith('--ice-server='))) {
    const urls = value.slice('--ice-server='.length).trim()
    if (urls) iceServers.push({ urls })
  }
  for (const value of args.filter((item) => item.startsWith('--turn='))) {
    const [urls, username, credential] = value.slice('--turn='.length).split('|')
    if (!urls || username === undefined || credential === undefined) throw new TypeError('--turn must use <url|username|credential>')
    iceServers.push({ urls, username, credential })
  }

  async function main(): Promise<void> {
    await mkdir(stateDir, { recursive: true })
    const explorer = createExplorerRuntime({
      stateDir,
      name,
      networkHost,
      networkPort,
      advertiseHosts,
      mdns,
      relayAddresses,
      webrtc,
      iceServers,
      hubUrl,
    })

    let server: Awaited<ReturnType<typeof startExplorerServer>> | undefined
    try {
      await explorer.start()
      server = await startExplorerServer(explorer, { host: webHost, port: webPort, stateDir })
    } catch (error) {
      await explorer.stop().catch(() => {})
      throw error
    }

    console.log(`DeviceNet Explorer  http://${webHost}:${server.port}`)
    console.log(`Device: ${explorer.runtime.localIdentity.id}`)
    console.log(`TCP endpoints: ${explorer.runtime.getLocalEndpoints().filter((endpoint) => endpoint.transport === 'tcp').length}`)
    if (hubUrl) console.log(`Hub: ${hubUrl} (signaling and discovery)`)
    console.log('Explorer UI is bound to localhost only. Use SSH port forwarding for remote access.')

    let stopping = false
    const stop = async (): Promise<void> => {
      if (stopping) return
      stopping = true
      await server?.close().catch(() => {})
      await explorer.stop().catch(() => {})
    }
    process.once('SIGINT', () => { void stop().finally(() => process.exit(0)) })
    process.once('SIGTERM', () => { void stop().finally(() => process.exit(0)) })
  }

  void main().catch((error) => {
    console.error('[explorer] startup failed:', error)
    process.exitCode = 1
  })
}
