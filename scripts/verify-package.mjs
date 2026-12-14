import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = path.join(root, 'release')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(path.join(output, 'pack.json'), 'utf8'))
assert.equal(manifest.name, pkg.name)
assert.equal(manifest.version, pkg.version)
assert.equal(manifest.filename, path.basename(manifest.filename))
const archive = path.join(output, manifest.filename)
const data = readFileSync(archive)
assert.equal(createHash('sha256').update(data).digest('hex'), manifest.sha256)
assert.equal('sha512-' + createHash('sha512').update(data).digest('base64'), manifest.integrity)
assert.equal(readFileSync(path.join(output, 'SHA256SUMS.txt'), 'utf8').trim(),
  manifest.sha256 + '  ' + manifest.filename)
const npm = process.env.npm_execpath
if (!npm) throw new Error('Run this script through npm run verify:package')

const consumer = mkdtempSync(path.join(tmpdir(), 'devicenet-package-'))
try {
  // No workspace links, source imports, or project-local node_modules.
  writeFileSync(path.join(consumer, 'package.json'),
    JSON.stringify({ name: 'devicenet-package-consumer', private: true, type: 'module' }))
  execFileSync(process.execPath, [
    npm, 'install', '--no-audit', '--no-fund', '--package-lock=false', '--save-exact', archive,
  ], { cwd: consumer, stdio: 'inherit', timeout: 600_000 })
  const installed = JSON.parse(readFileSync(path.join(consumer, 'node_modules', ...pkg.name.split('/'), 'package.json'), 'utf8'))
  assert.equal(installed.version, manifest.version)
  assert.equal(installed.name, manifest.name)
  assert.deepEqual(installed.exports, pkg.exports)

  // Type-check a real consumer against the installed declarations, with the
  // project's TypeScript compiler. As in the SDK tsconfig, skipLibCheck avoids
  // unrelated errors in third-party declaration files.
  const spec = JSON.stringify(pkg.name)
  const builtins = JSON.stringify(pkg.name + '/builtins')
  const utilities = JSON.stringify(pkg.name + '/utilities')
  writeFileSync(path.join(consumer, 'consumer.ts'), [
    'import { createDeviceNetwork, createMessageChannel, textCodec } from ' + spec,
    'import type { DNChannel, DNChannelIO, DNRuntime, DNDiscoveryProvider, DNTrustProvider, DNTransportProvider, DNTransportConnection, DNInboundChannel, DNInboundChannelHandler } from ' + spec,
    'import { DNFileIdentityStore, DNManualDiscoveryProvider, DNLocalTrustProvider, DNTcpTransportProvider } from ' + builtins,
    'import { DNManualSignalingExchange, encodeDeviceQr, decodeDeviceQr } from ' + utilities,
    'const network: DNRuntime = createDeviceNetwork({ identityStore: new DNFileIdentityStore("identity") })',
    'function send(channel: DNChannel) { return createMessageChannel(channel, textCodec).send("hello") }',
    'export type Providers = DNDiscoveryProvider | DNTrustProvider | DNTransportProvider',
    'export async function open(conn: DNTransportConnection): Promise<DNChannelIO> { return conn.openChannel("/test/1") }',
    'export function bind(conn: DNTransportConnection, handler: DNInboundChannelHandler) { return conn.onChannel(handler) }',
    'export type Inbound = DNInboundChannel',
    'void [network, send, DNManualDiscoveryProvider, DNLocalTrustProvider, DNTcpTransportProvider, DNManualSignalingExchange, encodeDeviceQr, decodeDeviceQr]',
  ].join('\n') + '\n')
  execFileSync(process.execPath, [
    path.join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict',
    '--skipLibCheck', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
    '--target', 'ES2022', 'consumer.ts',
  ], { cwd: consumer, stdio: 'inherit', timeout: 120_000 })

  copyFileSync(path.join(root, 'tests/package-smoke.test.mjs'), path.join(consumer, 'package-smoke.test.mjs'))
  execFileSync(process.execPath, ['--test', 'package-smoke.test.mjs'], {
    cwd: consumer, stdio: 'inherit', timeout: 120_000,
    env: { ...process.env, DEVICENET_TEST_PACKAGE: pkg.name },
  })
  console.log('Verified the installed tarball: ' + manifest.filename)
} finally {
  rmSync(consumer, { recursive: true, force: true })
}
