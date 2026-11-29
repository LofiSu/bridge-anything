import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../dist/core/bridge.js'

const [manifest, project, providerId, modelId] = process.argv.slice(2)
if (!manifest || !isAbsolute(manifest) || !project || !isAbsolute(project) || !providerId?.trim() || !modelId?.trim()) {
  throw new Error('Usage: node scripts/verify-pi-desktop-worker.mjs <absolute manifest> <absolute test project> <provider ID> <model ID>')
}
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const adapter = fileURLToPath(new URL('../dist/adapters/pi-desktop-worker.js', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'bridge-pi-desktop-worker-'))
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const grants = { 'pi-desktop': ['smoke'], peer: ['smoke'] }
const marker = randomUUID()
let bridge
try {
  writeFileSync(config, JSON.stringify({ database, grants, commands: { 'pi-desktop': {
    command: process.execPath, args: [adapter, providerId, modelId], cwd: project,
    timeoutMs: 85_000, stopGraceMs: 12_000, inheritEnv: ['PI_DESKTOP_MCP_MANIFEST'],
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['pi-desktop'])
  const { id } = bridge.delegate('peer', 'smoke', 'pi-desktop',
    'Reply with exactly this marker without quoting it or calling tools: ' + marker, 'native')
  bridge.close()
  bridge = undefined
  execFileSync(process.execPath, [cli, 'worker', config, '--once'], {
    env: { PI_DESKTOP_MCP_MANIFEST: manifest }, timeout: 100_000,
  })
  bridge = new Bridge(database, grants, ['pi-desktop'])
  const result = bridge.taskStatus('peer', id)
  assert.equal(result.status, 'succeeded', 'PI-Desktop did not complete the task')
  assert.ok(result.result?.trim() === marker, 'PI-Desktop did not return the exact marker')
  console.log('PASS PI-Desktop returned the requested marker and Bridge persisted it')
} finally {
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
