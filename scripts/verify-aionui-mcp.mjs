import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [binary] = process.argv.slice(2)
const { AIONUI_BASE_URL, AIONUI_CONVERSATION_ID, AIONUI_USER_ID } = process.env
if (!binary || !isAbsolute(binary) || !AIONUI_BASE_URL || !AIONUI_CONVERSATION_ID || !AIONUI_USER_ID) {
  throw new Error('Provide an absolute AionCore executable and the AIONUI_BASE_URL, AIONUI_CONVERSATION_ID and AIONUI_USER_ID context')
}
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'bridge-aionui-mcp-'))
try {
  const config = join(directory, 'bridge.json')
  writeFileSync(config, JSON.stringify({
    database: join(directory, 'bridge.sqlite'), grants: { aionui: ['smoke'] },
  }), { mode: 0o600 })
  const stdout = execFileSync(binary, ['config', 'mcp', 'test-connection'], {
    input: JSON.stringify({
      name: 'bridge',
      transport: { type: 'stdio', command: process.execPath, args: [cli, 'mcp', config, 'aionui'] },
    }),
    encoding: 'utf8', timeout: 20_000,
  })
  const response = JSON.parse(stdout)
  assert.equal(response.success, true)
  assert.equal(response.data?.success, true)
  for (const name of ['send_message', 'inbox_list', 'memory_get', 'delegate_task']) {
    assert.ok(response.data.tools.some(tool => tool.name === name), `AionCore did not discover ${name}`)
  }
  console.log('PASS AionCore discovered Bridge tools using native stdio MCP')
} finally {
  rmSync(directory, { recursive: true, force: true })
}
