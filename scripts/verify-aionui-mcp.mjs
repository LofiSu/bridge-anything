import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'
import { startHttp } from '../dist/mcp/http.js'

const run = promisify(execFile)

const [binary] = process.argv.slice(2)
const { AIONUI_BASE_URL, AIONUI_CONVERSATION_ID, AIONUI_USER_ID } = process.env
if (!binary || !isAbsolute(binary) || !AIONUI_BASE_URL || !AIONUI_CONVERSATION_ID || !AIONUI_USER_ID) {
  throw new Error('Provide an absolute AionCore executable and the AIONUI_BASE_URL, AIONUI_CONVERSATION_ID and AIONUI_USER_ID context')
}
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'bridge-aionui-mcp-'))
const database = join(directory, 'bridge.sqlite')
const grants = { aionui: ['smoke'] }
const testConnection = async transport => {
  const child = run(binary, ['config', 'mcp', 'test-connection'], { timeout: 20_000 })
  child.child.stdin.end(JSON.stringify({ name: 'bridge', transport }))
  const { stdout } = await child
  return JSON.parse(stdout)
}
const assertDiscovery = response => {
  assert.equal(response.success, true)
  assert.equal(response.data?.success, true)
  for (const name of ['send_message', 'inbox_list', 'memory_get', 'delegate_task']) {
    assert.ok(response.data.tools.some(tool => tool.name === name), `AionCore did not discover ${name}`)
  }
}

let bridge, http
try {
  const config = join(directory, 'bridge.json')
  writeFileSync(config, JSON.stringify({ database, grants }), { mode: 0o600 })
  assertDiscovery(await testConnection({
    type: 'stdio', command: process.execPath, args: [cli, 'mcp', config, 'aionui'],
  }))

  bridge = new Bridge(database, grants, [])
  const token = randomBytes(32).toString('base64url')
  http = await startHttp(bridge, new Map([[token, 'aionui']]), 0)
  const transport = { type: 'http', url: `http://127.0.0.1:${http.port}/mcp` }
  const rejected = await testConnection(transport)
  assert.equal(rejected.data?.success, false, 'AionCore connected to Bridge without credentials')
  assertDiscovery(await testConnection({
    ...transport, headers: { Authorization: 'Bearer ' + token },
  }))
  console.log('PASS AionCore discovered Bridge tools over stdio and authenticated streamable HTTP')
} finally {
  try {
    await http?.close()
  } finally {
    bridge?.close()
    rmSync(directory, { recursive: true, force: true })
  }
}
