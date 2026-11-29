import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../dist/core/bridge.js'

const [orca, project, agent] = process.argv.slice(2)
if (!orca || !isAbsolute(orca) || !project || !isAbsolute(project) || !agent || !/^[a-z][a-z0-9-]*$/.test(agent)) {
  throw new Error('Usage: node scripts/verify-orca-worker.mjs <absolute Orca executable> <absolute registered Orca workspace> <agent-id>')
}
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const adapter = fileURLToPath(new URL('../dist/adapters/orca-worker.js', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'bridge-orca-worker-'))
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const grants = { orca: ['smoke'], peer: ['smoke'] }
const marker = randomUUID()
let bridge
try {
  writeFileSync(config, JSON.stringify({
    database, grants, commands: { orca: {
      command: process.execPath, args: [adapter, orca, agent], cwd: project,
      timeoutMs: 270_000, inheritEnv: ['HOME', 'PATH'],
    } },
  }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['orca'])
  const { id } = bridge.delegate('peer', 'smoke', 'orca',
    'Reply with exactly this text, with no formatting and without using tools: ' + marker, 'live-smoke')
  bridge.close()
  bridge = undefined

  execFileSync(process.execPath, [cli, 'worker', config, '--once'], { timeout: 280_000 })

  bridge = new Bridge(database, grants, ['orca'])
  const result = bridge.taskStatus('peer', id)
  assert.equal(result.status, 'succeeded', 'Orca did not complete the Bridge task')
  assert.ok(result.result?.trim() === marker,
    'Orca completed the transcript without returning the requested marker')
  console.log('PASS Orca returned the model marker and Bridge persisted it across database reopen')
} finally {
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
