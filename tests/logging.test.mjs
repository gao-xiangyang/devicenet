import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

function run(DEBUG) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { createLogger, errorCode } from './dist/internal/logger.js'
    const a = createLogger('core:runtime')
    const b = createLogger('transport:webrtc')
    a.info('runtime-marker')
    a.debug('trace-marker')
    b.error('webrtc-marker code=%s', errorCode(new Error('SECRET_PAYLOAD')))
  `], { encoding: 'utf8', env: { ...process.env, DEBUG, DEBUG_COLORS: '0' } })
  assert.equal(result.status, 0, result.stderr)
  return result.stderr
}
test('logging is silent by default', () => assert.equal(run(''), ''))
test('namespace filters and error redaction', () => {
  const output = run('devicenet:*,-*:trace')
  assert.match(output, /runtime-marker/)
  assert.match(output, /webrtc-marker/)
  assert.doesNotMatch(output, /trace-marker|SECRET_PAYLOAD/)
  assert.doesNotMatch(run('devicenet:transport:webrtc*'), /runtime-marker/)
})
