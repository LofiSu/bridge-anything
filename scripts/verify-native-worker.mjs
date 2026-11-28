import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cliPreset } from '../src/adapters/cli-presets.ts'
import { Bridge } from '../src/core/bridge.ts'

const [first, second] = process.argv.slice(2)
const cursorOnly = first === '--cursor'
if (!second || !isAbsolute(second) || (!cursorOnly && (!first || !isAbsolute(first)))) {
  throw new Error('Usage: node scripts/verify-native-worker.mjs <absolute-claude-bin> <absolute-codex-bin> | --cursor <absolute-cursor-bin>')
}
const directory = mkdtempSync(join(tmpdir(), 'bridge-native-worker-'))
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const base = { cwd: '.', timeoutMs: 60_000, inheritEnv: ['HOME', 'PATH', 'LANG', 'CODEX_HOME'] }
const commands = cursorOnly
  ? { cursor: {
      ...base,
      command: second,
      args: ['--trust', '--model', 'auto', ...cliPreset('cursor').args],
      promptMode: 'argument',
      inheritEnv: ['HOME', 'PATH', 'LANG', 'CURSOR_API_KEY'],
    } }
  : {
      claude: { ...base, command: first, preset: 'claude-code' },
      codex: { ...base, command: second, preset: 'codex' },
    }
const targets = Object.keys(commands)
const grants = Object.fromEntries(['requester', ...targets].map(identity => [identity, ['smoke']]))

let bridge
try {
  writeFileSync(config, JSON.stringify({
    database,
    grants,
    commands,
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
