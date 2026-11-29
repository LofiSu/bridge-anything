import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const adapter = fileURLToPath(new URL('../src/adapters/t3code-worker.ts', import.meta.url))
const prompt = '--wait=false\nKeep this text literal.'

test('T3 Code Worker delivers stdin and requires a completed run with assistant text', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-t3code-'))
  try {
    const bin = join(directory, 't3.cjs')
    writeFileSync(bin, `#!${process.execPath}
const assert = require('node:assert/strict')
const fs = require('node:fs')
const mode = fs.readFileSync('mode', 'utf8')
const flags = ['thread', 'start', '.', '-', '--title', 'Bridge Anything', '--wait', '--json']
if (mode === 'explicit') flags.push('--provider', 'codex-default', '--model', 'fixture')
assert.deepEqual(process.argv.slice(2), flags)
assert.equal(fs.readFileSync(0, 'utf8'), ${JSON.stringify(prompt)})
const threadId = 'thread-01'
if (mode === 'waiting') process.exit(2)
const result = mode === 'started' ? { threadId, runId: null } :
  { threadId, runId: 'run-01', status: 'completed', reply: 'final reply' }
console.log(JSON.stringify(result))
`, { mode: 0o700 })

    for (const mode of ['completed', 'explicit', 'started', 'waiting']) {
      writeFileSync(join(directory, 'mode'), mode)
      const selection = mode === 'explicit' ? ['codex-default', 'fixture'] : []
      const completes = mode === 'completed' || mode === 'explicit'
      const result = spawnSync(process.execPath, [adapter, bin, ...selection], {
        cwd: directory, input: prompt, encoding: 'utf8', timeout: 10_000,
      })
      assert.equal(result.status, completes ? 0 : 1, result.stderr)
      assert.equal(result.stdout, completes ? 'final reply' : '')
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
