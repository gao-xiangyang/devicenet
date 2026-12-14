/**
 * 璁惧娉ㄥ唽涓績銆傜櫥璁板湪绾胯澶囥€佸垎鍙戣澶囧垪琛ㄣ€佸湪璁惧涔嬮棿杞彂淇′护銆? *
 *   node --import ./tests/ts-loader.mjs examples/device-network-hub/index.ts [--port=18890] [--host=127.0.0.1]
 *
 * 杩欐槸娴嬭瘯鐢ㄧ殑鏈嶅姟绔細鍙洃鍚湰鏈猴紝涓嶈惤鐩橈紝涓嶉獙璇佽皟鐢ㄦ柟鏄皝銆? * 杩炰笂瀹冪殑璁惧褰兼鍙鈥斺€旇繖鏄祴璇曟湇鍔″櫒鐨勭害瀹氾紝涓嶆槸浜у搧鐨勪俊浠绘ā鍨嬨€? */
import { createServer, type IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { createHubRegistry } from './lib/registry.js'

const args = process.argv.slice(2)
const option = (name: string): string | undefined => args.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const host = option('host') ?? '127.0.0.1'
const port = Number(option('port') ?? 18_890)

const registry = createHubRegistry()
const server = createServer((request: IncomingMessage, response) => {
  // 鍙湁涓€涓彧璇绘帴鍙ｏ細鐪嬬湅褰撳墠璋佸湪绾匡紝鏂逛究鎺掓煡
  if (request.method === 'GET' && request.url === '/devices') {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify(registry.deviceIds))
    return
  }
  response.writeHead(404).end()
})
server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => { registry.handleUpgrade(request, socket, head) })

server.listen(port, host, () => {
  console.log(`Device Network Hub ws://${host}:${port} (GET /devices for online device IDs)`)
})

let stopping = false
const stop = (): void => {
  if (stopping) return
  stopping = true
  registry.close()
  server.close(() => process.exit(0))
  // Let active sockets finish briefly, then force process shutdown.
  setTimeout(() => process.exit(0), 1_000).unref()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)

