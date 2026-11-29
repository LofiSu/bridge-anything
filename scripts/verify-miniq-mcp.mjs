import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../dist/core/bridge.js'

const [checkout] = process.argv.slice(2)
assert.ok(checkout, 'Pass the miniQ source checkout')
const tests = resolve(checkout, 'crates/miniq-daemon/tests')
const fixture = join(tests, 'bridge_native_mcp.rs')
const upstream = readFileSync(join(tests, 'm6_mcp.rs'), 'utf8')
const start = upstream.indexOf('#[tokio::test]')
const end = upstream.indexOf('#[tokio::test]', start + 1)
assert.ok(start >= 0 && end > start)
let source = upstream.slice(0, end)
function substitute(from, to) {
  assert.ok(source.includes(from), 'Upstream fixture contract changed: ' + from)
  source = source.replace(from, to)
}
substitute('"tool": "echo", "arguments": {"message": "hello mcp"}',
  '"tool": "send_message", "arguments": {"project": "smoke", "recipient": "peer", "body": "native miniQ delivery", "key": "native-miniq"}')
substitute('"command": mock_mcp_path(), "args": []',
  '"command": std::env::var("BRIDGE_FIXTURE_NODE").unwrap(), "args": serde_json::from_str::<Value>(&std::env::var("BRIDGE_FIXTURE_ARGS").unwrap()).unwrap()')
substitute('assert_eq!(servers[0]["tools"][0]["name"], "echo");',
  'assert!(servers[0]["tools"].as_array().unwrap().iter().any(|tool| tool["name"] == "send_message"));')
substitute('assert_eq!(content, "echo: hello mcp");',
  'assert_eq!(serde_json::from_str::<Value>(content).unwrap()["body"], "native miniQ delivery");')

const dir = mkdtempSync(join(tmpdir(), 'bridge-miniq-'))
const database = join(dir, 'bridge.sqlite')
const config = join(dir, 'bridge.json')
const grants = { miniq: ['smoke'], peer: ['smoke'] }
let created = false
try {
  writeFileSync(config, JSON.stringify({ database, grants }), { mode: 0o600 })
  writeFileSync(fixture, source, { flag: 'wx' })
  created = true
  const result = spawnSync('cargo', ['test', '--locked', '-p', 'miniq-daemon', '--test', 'bridge_native_mcp'], {
    cwd: resolve(checkout), stdio: 'inherit',
    env: { ...process.env, BRIDGE_FIXTURE_NODE: process.execPath, BRIDGE_FIXTURE_ARGS: JSON.stringify([
      fileURLToPath(new URL('../dist/cli.js', import.meta.url)), 'mcp', config, 'miniq',
    ]) },
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, 'Native miniQ test failed')
  const bridge = new Bridge(database, grants)
  try {
    assert.deepEqual(bridge.inbox('peer', 'smoke').map(({ sender, recipient, body }) => ({ sender, recipient, body })),
      [{ sender: 'miniq', recipient: 'peer', body: 'native miniQ delivery' }])
  } finally {
    bridge.close()
  }
} finally {
  if (created) rmSync(fixture)
  rmSync(dir, { recursive: true, force: true })
}
