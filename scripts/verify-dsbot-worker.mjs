import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../dist/core/bridge.js'

const [url, botId] = process.argv.slice(2)
const token = process.env.DSBOT_MCP_TOKEN
if (!url || !botId?.trim() || !token?.trim()) {
  throw new Error('Usage: DSBOT_MCP_TOKEN=<token> node scripts/verify-dsbot-worker.mjs <loopback MCP URL> <Bot ID>')
}
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const adapter = fileURLToPath(new URL('../dist/adapters/dsbot-worker.js', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'bridge-ds-bot-worker-'))
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const grants = { 'ds-bot': ['smoke'], peer: ['smoke'] }
const marker = randomUUID()
let bridge
try {
  writeFileSync(config, JSON.stringify({ database, grants, commands: { 'ds-bot': {
    command: process.execPath, args: [adapter, url, botId], cwd: directory,
    timeoutMs: 85_000, stopGraceMs: 12_000, inheritEnv: ['DSBOT_MCP_TOKEN'],
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['ds-bot'])
  const { id } = bridge.delegate('peer', 'smoke', 'ds-bot',
    'Reply with exactly this marker without quoting it or calling tools: ' + marker, 'native')
  bridge.close()
  bridge = undefined
  execFileSync(process.execPath, [cli, 'worker', config, '--once'], {
    env: { DSBOT_MCP_TOKEN: token }, timeout: 100_000,
  })
  bridge = new Bridge(database, grants, ['ds-bot'])
  const result = bridge.taskStatus('peer', id)
  assert.equal(result.status, 'succeeded', 'DS Bot did not complete the task')
  assert.ok(result.result?.trim() === marker, 'DS Bot did not return the exact marker')
  console.log('PASS DS Bot returned the requested marker and Bridge persisted it')
} finally {
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
