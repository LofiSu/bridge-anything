import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const adapter = fileURLToPath(new URL('../src/adapters/penguin-worker.ts', import.meta.url))

test('Penguin Worker returns only a completed assistant reply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-penguin-test-'))
  try {
    const executable = join(dir, 'penguin')
    writeFileSync(executable, `#!${process.execPath}
const args = process.argv.slice(2)
if (args.slice(0, 4).join(' ') !== 'run --json --timeout 45s') process.exit(2)
const prompt = args[4]
if (prompt !== '--message=--answer' && prompt !== '--message=running') process.exit(2)
console.log(JSON.stringify({ sessionId: 'fixture', status: prompt.endsWith('running') ? 'running' : 'completed', text: 'assistant reply' }))
`, { mode: 0o700 })
    const done = await run(process.execPath, [adapter, executable, '--answer'])
    assert.equal(done.stdout, 'assistant reply')
    await assert.rejects(run(process.execPath, [adapter, executable, 'running']), {
      stderr: 'Penguin task continued after the CLI wait expired\n',
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
