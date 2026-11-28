import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../dist/core/bridge.js'

const [port] = process.argv.slice(2)
const token = process.env.HANA_TOKEN
if (!/^\d+$/.test(port ?? '') || !token) {
  throw new Error('Set HANA_TOKEN and run node scripts/verify-hanako-mcp.mjs <isolated HanaAgent port>')
}
const endpoint = new URL(`http://127.0.0.1:${port}/api/mcp/`)
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'bridge-hanako-'))
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const grants = { hanako: ['smoke'], peer: ['smoke'] }
const name = 'bridge-fixture-' + randomUUID()
async function request(path, method = 'GET', body) {
  const response = await fetch(new URL(path, endpoint), {
    method, redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  assert.ok(response.ok, `HanaAgent ${method} ${path} returned HTTP ${response.status}`)
  return response.json()
}

let bridge
let connector
let changedEnabled = false
try {
  writeFileSync(config, JSON.stringify({ database, grants }), { mode: 0o600 })
  bridge = new Bridge(database, grants)
  const state = await request('state')
  if (!state.enabled) {
    await request('settings/enabled', 'PUT', { enabled: true })
    changedEnabled = true
  }
  const registration = await request('connectors', 'POST', {
    id: name, name, enabled: true, transport: 'stdio', command: process.execPath,
    args: [cli, 'mcp', config, 'hanako'],
  })
  connector = 'connectors/' + encodeURIComponent(registration.connector.id)
  const { tools } = await request(connector + '/refresh-tools', 'POST', {})
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'acknowledge', 'delegate_task', 'inbox_list', 'memory_get', 'memory_list',
    'memory_put', 'reply', 'send_message', 'targets_list', 'task_cancel', 'task_get',
  ])
  const invoke = async (tool, args) => {
    const { result } = await request(`${connector}/app-tools/${tool}/call`, 'POST', { arguments: args })
    assert.ok(!result.isError, JSON.stringify(result))
    return result.structuredContent
  }

  const sent = await invoke('send_message', { project: 'smoke', recipient: 'peer', body: 'Hana fixture', key: 'send' })
  assert.equal(sent.sender, 'hanako')
  assert.deepEqual(bridge.inbox('peer', 'smoke'), [sent])
  const reply = bridge.reply('peer', sent.id, 'Peer fixture', 'reply')
  assert.equal(reply.conversation, sent.conversation)
  assert.deepEqual((await invoke('inbox_list', { project: 'smoke' })).messages, [reply])
  console.log('PASS HanaAgent discovered every Bridge tool and completed a native MCP round trip')
} finally {
  try {
    try {
      if (connector) await request(connector, 'DELETE')
    } finally {
      if (changedEnabled) await request('settings/enabled', 'PUT', { enabled: false })
    }
  } finally {
    bridge?.close()
    rmSync(directory, { recursive: true, force: true })
  }
}
