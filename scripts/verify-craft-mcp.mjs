import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Bridge } from '../dist/core/bridge.js'

const [source] = process.argv.slice(2)
if (!source || !isAbsolute(source)) {
  throw new Error('Usage: node scripts/verify-craft-mcp.mjs <absolute path to Craft MCP client.ts>')
}
const { CraftMcpClient } = await import(pathToFileURL(source).href)
const directory = mkdtempSync(join(tmpdir(), 'bridge-craft-mcp-'))
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { 'craft-agents': ['smoke'], peer: ['smoke'] }
const body = randomUUID()
let bridge, client
try {
  writeFileSync(config, JSON.stringify({ database, grants }), { mode: 0o600 })
  bridge = new Bridge(database, grants, [])
  client = new CraftMcpClient({
    transport: 'stdio',
    command: process.execPath,
    args: [cli, 'mcp', config, 'craft-agents'],
  })
  await client.connect()
  assert.ok((await client.listTools()).some(tool => tool.name === 'send_message'))
  const receipt = await client.callTool('send_message', {
    project: 'smoke', recipient: 'peer', body, key: 'craft-client',
  })
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].sender, 'craft-agents')
  assert.equal(inbox[0].body, body)
  assert.equal(receipt.structuredContent.id, inbox[0].id)
  console.log('PASS Craft Agents MCP client discovered Bridge and returned the durable message ID')
} finally {
  try {
    await client?.close()
  } finally {
    bridge?.close()
    rmSync(directory, { recursive: true, force: true })
  }
}
