import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = path.join(root, 'release')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const npm = process.env.npm_execpath
if (!npm) throw new Error('Run this script through npm run pack')

// Build once. Skip lifecycle scripts for the following npm pack so that
// prepack does not rebuild the accepted distribution.
execFileSync(process.execPath, [npm, 'run', 'build'], { cwd: root, stdio: 'inherit' })
mkdirSync(output, { recursive: true })
const [result] = JSON.parse(execFileSync(process.execPath, [
  npm, 'pack', '--ignore-scripts', '--json', '--pack-destination', output,
], { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }))
assert.equal(result.name, pkg.name)
assert.equal(result.version, pkg.version)
assert.equal(result.filename, path.basename(result.filename))

const paths = new Set(result.files.map(file => file.path))
for (const name of ['package.json', 'README.md', 'LICENSE', 'CHANGELOG.md']) {
  assert(paths.has(name), 'Missing package file: ' + name)
}
for (const entry of Object.values(pkg.exports)) {
  for (const name of [entry.types, entry.import]) {
    assert(paths.has(name.slice(2)), 'Missing exported entry: ' + name)
  }
}
const allowed = new Set(['package.json', 'README.md', 'README.zh-CN.md', 'LICENSE', 'CHANGELOG.md'])
for (const name of paths) {
  assert(allowed.has(name) || /^dist\/[^\\]+\.(?:js|d\.ts)$/.test(name),
    'Unexpected package file: ' + name)
}

const bytes = readFileSync(path.join(output, result.filename))
const sha256 = createHash('sha256').update(bytes).digest('hex')
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
assert.equal(integrity, result.integrity)
writeFileSync(path.join(output, 'SHA256SUMS.txt'), sha256 + '  ' + result.filename + '\n')
writeFileSync(path.join(output, 'pack.json'), JSON.stringify({
  name: result.name, version: result.version, filename: result.filename,
  sha256, integrity, size: bytes.length, files: result.files.map(file => file.path),
}, null, 2) + '\n')
console.log('Packed ' + result.filename + ' (' + bytes.length + ' bytes)')
console.log('SHA-256: ' + sha256)
