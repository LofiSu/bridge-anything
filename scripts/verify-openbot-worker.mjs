import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [automation, openbotCli] = process.argv.slice(2)
assert.ok(automation && openbotCli, 'Pass the isolated OpenBot automation directory and CLI')
const dir = mkdtempSync(join(tmpdir(), 'bridge-openbot-worker-'))
const database = join(dir, 'bridge.sqlite')
const config = join(dir, 'bridge.json')
const grants = { openbot: ['smoke'], peer: ['smoke'] }
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
let bridge
try {
  writeFileSync(config, JSON.stringify({ database, grants, commands: { openbot: {
    command: process.execPath,
    args: [openbotCli, 'run', 'agent-ada', '-', '--wait', '--timeout', '15s'],
    promptMode: 'stdin', cwd: dir, timeoutMs: 20_000, inheritEnv: ['OPENBOT_AUTOMATION_DIR'],
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['openbot'])
  const { id } = bridge.delegate('peer', 'smoke', 'openbot', 'Bridge delegated task from stdin', 'native')
  await promisify(execFile)(process.execPath, [cli, 'worker', config, '--once'], {
    env: { ...process.env, OPENBOT_AUTOMATION_DIR: automation }, timeout: 25_000,
  })
  bridge.close()
  bridge = new Bridge(database, grants, ['openbot'])
  const task = bridge.taskStatus('peer', id)
  assert.equal(task.status, 'succeeded', JSON.stringify(task))
  assert.equal(task.result, 'Answer of turn-delivery-1\n')
  console.log('PASS OpenBot native automation delivered a task and Bridge persisted its answer')
} finally {
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
