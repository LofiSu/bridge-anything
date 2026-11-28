import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../src/core/bridge.ts'

const [claude, codex] = process.argv.slice(2)
if (![claude, codex].every(value => value && isAbsolute(value))) {
  throw new Error('Usage: node scripts/verify-native-worker.mjs <absolute-claude-bin> <absolute-codex-bin>')
}
const directory = mkdtempSync(join(tmpdir(), 'bridge-native-worker-'))
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const grants = { requester: ['smoke'], claude: ['smoke'], codex: ['smoke'] }
const targets = ['claude', 'codex']
const base = { cwd: '.', timeoutMs: 60_000, inheritEnv: ['HOME', 'PATH', 'LANG', 'CODEX_HOME'] }

let bridge
try {
  writeFileSync(config, JSON.stringify({
    database,
    grants,
    commands: {
      claude: { ...base, command: claude, preset: 'claude-code' },
      codex: { ...base, command: codex, preset: 'codex' },
    },
  }), { mode: 0o600 })
  bridge = new Bridge(database, grants, targets)
  const jobs = targets.map(target => {
    const marker = `BRIDGE_WORKER_${target.toUpperCase()}_OK`
    const job = bridge.delegate('requester', 'smoke', target,
      `Reply with exactly ${marker}. Do not use tools.`, target)
    return { id: job.id, target, marker }
  })
  let successes = 0
  for (const { id, target, marker } of jobs) {
    execFileSync(process.execPath, [cli, 'worker', config, '--once'], { timeout: 70_000, stdio: 'pipe' })
    const completed = bridge.taskStatus('requester', id)
    const matched = completed.status === 'succeeded' && completed.result?.trim() === marker
    if (matched) successes++
    console.log(JSON.stringify({ target, status: completed.status, matched }))
  }
  assert.equal(successes, jobs.length, 'native Worker result did not match')
} finally {
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
