import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { Bridge } from '../dist/core/bridge.js'

const [almaCli, port] = process.argv.slice(2)
if (!almaCli || !/^\d+$/.test(port ?? '')) {
  throw new Error('Usage: node scripts/verify-alma-mcp.mjs <alma CLI> <isolated Alma server port>')
}
const url = new URL(`http://127.0.0.1:${port}`)
const directory = mkdtempSync(join(tmpdir(), 'bridge-alma-fixture-'))
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const grants = { alma: ['smoke'], peer: ['smoke'] }
const name = 'bridgeanythingfixture'
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const request = (path, options) => fetch(new URL(path, url), {
  ...options, signal: AbortSignal.timeout(5000),
})
const invoke = (tool, args) => {
  const response = JSON.parse(execFileSync(almaCli, ['tool', 'call', `${name}__${tool}`, JSON.stringify(args)], {
    env: { ALMA_API_URL: url.origin, PATH: process.env.PATH }, encoding: 'utf8', timeout: 10_000,
  }))
  assert.ok(!response.isError, JSON.stringify(response))
  return response.structuredContent ?? JSON.parse(response.content[0].text)
}

let registered = false
let bridge
try {
  writeFileSync(config, JSON.stringify({ database, grants }), { mode: 0o600 })
  bridge = new Bridge(database, grants)
  const response = await request('/api/mcp-servers', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, config: { command: process.execPath, args: [cli, 'mcp', config, 'alma'] } }),
  })
  assert.equal(response.status, 201, await response.text())
  registered = true
  for (let attempt = 0; attempt < 20; attempt++) {
    const tools = await request('/api/mcp-client/tools')
    if (tools.ok && (await tools.text()).includes(`${name}__send_message`)) break
    await delay(250)
  }

  const sent = invoke('send_message', { project: 'smoke', recipient: 'peer', body: 'Alma fixture', key: 'send' })
  assert.equal(sent.sender, 'alma')
  assert.deepEqual(bridge.inbox('peer', 'smoke'), [sent])
  const reply = bridge.reply('peer', sent.id, 'Peer fixture', 'reply')
  assert.equal(reply.conversation, sent.conversation)
  assert.deepEqual(invoke('inbox_list', { project: 'smoke' }).messages, [reply])
  console.log('PASS Alma native MCP send and inbox reply in the original conversation')
} finally {
  try {
    if (registered) await request(`/api/mcp-servers/${name}`, { method: 'DELETE' })
  } finally {
    bridge?.close()
    rmSync(directory, { recursive: true, force: true })
  }
}
