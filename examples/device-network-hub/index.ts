import { createServer, type IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { createHubRegistry } from './lib/registry.js'

const args = process.argv.slice(2)
const option = (name: string): string | undefined => args.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const host = option('host') ?? '127.0.0.1'
const port = Number(option('port') ?? 18_890)

function isLoopback(value: string): boolean {
  const normalized = value.toLowerCase().replace(/^\[|\]$/g, '')
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1'
}

async function main(): Promise<void> {
  if (!isLoopback(host)) throw new Error('The example Hub is local-only. Bind to localhost and use an SSH tunnel for remote access.')
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) throw new TypeError('port must be an integer between 0 and 65535')

  const registry = createHubRegistry()
  const server = createServer((request: IncomingMessage, response) => {
    if (request.method === 'GET' && request.url === '/devices') {
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      response.end(JSON.stringify(registry.deviceIds))
      return
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found')
  })

  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    registry.handleUpgrade(request, socket, head)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  console.log(`Device Network test Hub ws://${host}:${actualPort}`)
  console.log(`Online devices: http://${host}:${actualPort}/devices`)
  console.log('Local test service only: no account authorization, TLS termination, or persistent storage.')

  let stopping = false
  const stop = (): void => {
    if (stopping) return
    stopping = true
    registry.close()
    server.close(() => { process.exitCode = 0 })
    server.closeAllConnections()
    setTimeout(() => process.exit(0), 1_000).unref()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

void main().catch((error) => {
  console.error('[hub] startup failed:', error)
  process.exitCode = 1
})
