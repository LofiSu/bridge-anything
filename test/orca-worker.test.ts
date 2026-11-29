import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const adapter = fileURLToPath(new URL('../src/adapters/orca-worker.ts', import.meta.url))
const prompt = '--surface terminal\nKeep this text literal.'

test('Orca Worker waits for the journaled chat turn and returns its final assistant text', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-orca-'))
  try {
    const bin = join(directory, 'orca.cjs')
    writeFileSync(bin, `#!${process.execPath}
const assert = require('node:assert/strict')
const fs = require('node:fs')
const args = process.argv.slice(2)
const send = result => console.log(JSON.stringify({ ok: true, result }))
if (args[1] === 'launch') {
  assert.deepEqual(args, ['agent', 'launch', '--environment', 'local', '--agent', 'codex',
    '--worktree=path:' + process.cwd(), '--surface', 'chat', '--prompt=' + ${JSON.stringify(prompt)}, '--json'])
  send({ outcome: { kind: 'structured', sessionId: 'chat-01' }, prompt: { outcome: 'journaled' } })
} else {
  assert.deepEqual(args, ['agent', 'read', 'orca_session_id:chat-01', '--environment', 'local',
    '--limit', '100', '--json'])
  const finished = fs.existsSync('polled')
  fs.writeFileSync('polled', '')
  send({ source: 'chat', orcaSessionId: 'orca_session_id:chat-01', limited: false,
    state: finished ? 'done' : 'working',
    entries: [{ kind: 'message', role: 'assistant', text: finished ? 'final reply' : 'partial' }] })
}
`, { mode: 0o700 })
    const result = spawnSync(process.execPath, [adapter, bin, 'codex'], {
      cwd: directory, input: prompt, encoding: 'utf8', timeout: 10_000,
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'final reply')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
