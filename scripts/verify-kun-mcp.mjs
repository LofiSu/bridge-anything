import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [entry] = process.argv.slice(2)
assert.ok(entry && isAbsolute(entry), 'Pass the absolute Kun CLI module path')
const dir = mkdtempSync(join(tmpdir(), 'bridge-kun-'))
const workspace = join(dir, 'workspace')
const data = join(dir, 'data')
const config = join(dir, 'bridge.json')
const kunConfig = join(dir, 'kun.json')
const database = join(dir, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { kun: ['smoke'], peer: ['smoke'] }
const run = promisify(execFile)
const args = [entry, 'exec', '--config', kunConfig, '--data-dir', data, '--workspace', workspace]
const options = { cwd: workspace, env: { HOME: dir, PATH: process.env.PATH }, timeout: 30_000 }

try {
  mkdirSync(workspace)
  mkdirSync(data)
  writeFileSync(config, JSON.stringify({ database, grants }), { mode: 0o600 })
  writeFileSync(kunConfig, JSON.stringify({
    capabilities: { mcp: { enabled: true, servers: { bridge: {
      enabled: true, transport: 'stdio', command: process.execPath, cwd: workspace,
      args: [cli, 'mcp', config, 'kun'], trustScope: 'user',
    } } } },
  }), { mode: 0o600 })
  const { stdout: listed } = await run(process.execPath, [...args, '--list-tools', '--json'], options)
  const name = JSON.stringify(JSON.parse(listed)).match(/"([^"]*bridge[^"]*send_message)"/)?.[1]
  assert.ok(name, 'Kun did not discover the Bridge send tool')
  const body = 'Kun native MCP delivery'
  const { stdout } = await run(process.execPath, [...args, name, '--args',
    JSON.stringify({ project: 'smoke', recipient: 'peer', body, key: 'native-kun' }), '--json'], options)
  const bridge = new Bridge(database, grants)
  try {
    const inbox = bridge.inbox('peer', 'smoke')
    assert.equal(inbox.length, 1, stdout)
    assert.equal(inbox[0].sender, 'kun')
    assert.equal(inbox[0].body, body)
    assert.ok(stdout.includes(inbox[0].id), 'Kun must return the persisted message ID')
  } finally {
    bridge.close()
  }
  console.log('PASS Native Kun discovered, called and received the receipt of a Bridge MCP send')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
