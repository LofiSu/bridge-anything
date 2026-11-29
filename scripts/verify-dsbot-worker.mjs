import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../dist/core/bridge.js'

const [url, botId, inboxDatabase, extra] = process.argv.slice(2)
const token = process.env.DSBOT_MCP_TOKEN
if (!url || !botId?.trim() || !token?.trim() || extra !== undefined
  || (inboxDatabase !== undefined && (!isAbsolute(inboxDatabase) || !existsSync(inboxDatabase)))) {
  throw new Error('Usage: DSBOT_MCP_TOKEN=<token> node scripts/verify-dsbot-worker.mjs <loopback MCP URL> <Bot ID> [absolute MCP inbox database]')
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
  const prompt = inboxDatabase
    ? 'Call Bridge send_message in project smoke to peer, with this body and idempotency key: ' + marker
      + '. Reply with only the returned message ID.'
    : 'Reply with exactly this marker without quoting it or calling tools: ' + marker
  const { id } = bridge.delegate('peer', 'smoke', 'ds-bot', prompt, 'native')
  bridge.close()
  bridge = undefined
  execFileSync(process.execPath, [cli, 'worker', config, '--once'], {
    env: { DSBOT_MCP_TOKEN: token }, timeout: 100_000,
  })
  bridge = new Bridge(database, grants, ['ds-bot'])
  const result = bridge.taskStatus('peer', id)
  assert.equal(result.status, 'succeeded', 'DS Bot did not complete the task')
  if (inboxDatabase) {
    const inbox = new Bridge(inboxDatabase, grants)
    try {
      const message = inbox.inbox('peer', 'smoke').find(entry => entry.sender === 'ds-bot' && entry.body === marker)
      assert.ok(message, 'DS Bot did not send the marker to the peer inbox')
      assert.equal(result.result?.trim(), message.id, 'DS Bot did not return the persisted message ID')
      console.log('PASS DS Bot called Bridge and returned the durable message ID')
    } finally {
      inbox.close()
    }
  } else {
    assert.ok(result.result?.trim() === marker, 'DS Bot did not return the exact marker')
    console.log('PASS DS Bot returned the requested marker and Bridge persisted it')
  }
} finally {
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
