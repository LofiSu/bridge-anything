import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'
import { startHttp } from '../dist/mcp/http.js'

const [checkout] = process.argv.slice(2)
assert.ok(checkout, 'Pass the OpenBot source checkout containing the native fixture')
const dir = mkdtempSync(join(tmpdir(), 'bridge-openbot-'))
const path = join(dir, 'bridge.sqlite')
const grants = { openbot: ['smoke'], peer: ['smoke'] }
const token = randomUUID()
const bridge = new Bridge(path, grants)
let http
try {
  const root = join(dir, 'openbot')
  mkdirSync(root)
  http = await startHttp(bridge, new Map([[token, 'openbot']]), 0)
  const { stdout } = await promisify(execFile)('bun', [
    'scripts/bridge-native-mcp.ts', root, 'http://127.0.0.1:' + http.port + '/mcp',
  ], { cwd: resolve(checkout), env: { ...process.env, BRIDGE_FIXTURE_TOKEN: token }, timeout: 60_000 })
  const reopened = new Bridge(path, grants)
  try {
    const inbox = reopened.inbox('peer', 'smoke')
    assert.equal(inbox.length, 1)
    assert.equal(inbox[0].sender, 'openbot')
    assert.equal(inbox[0].body, 'OpenBot native delivery')
    assert.ok(stdout.split('\n').includes(inbox[0].id), 'Native OpenBot receipt must match the persisted ID')
  } finally {
    reopened.close()
  }
  console.log('PASS Native OpenBot MCP gateway wrote a message and received its persisted receipt')
} finally {
  await http?.close()
  bridge.close()
  rmSync(dir, { recursive: true, force: true })
}
