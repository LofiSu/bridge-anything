import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [entry] = process.argv.slice(2)
assert.ok(entry && isAbsolute(entry), 'Pass the installed pen.dev CLI entry point')
const root = mkdtempSync(join(tmpdir(), 'bridge-pencil-'))
const config = join(root, 'bridge.json')
const database = join(root, 'bridge.sqlite')
const output = join(root, 'output.pen')
const grants = { peer: ['smoke'], pencil: ['smoke'] }
const args = [entry, '--out', output, '--prompt']
const prompt = 'Create a blank canvas'
const options = { cwd: root, env: { HOME: root, PATH: process.env.PATH }, timeout: 15_000 }
const run = promisify(execFile)
let bridge
try {
  await assert.rejects(run(process.execPath, [...args, prompt], options), {
    stderr: /Authentication required/,
  })
  writeFileSync(config, JSON.stringify({ database, grants, commands: { pencil: {
    command: process.execPath, args, cwd: root, promptMode: 'argument', inheritEnv: ['HOME', 'PATH'],
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['pencil'])
  const task = bridge.delegate('peer', 'smoke', 'pencil', prompt, 'pencil-auth')
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
  await run(process.execPath, [cli, 'worker', config, '--once'], options)
  const result = bridge.taskStatus('peer', task.id)
  assert.equal(result.status, 'failed')
  assert.match(result.result, /agent exited with code [1-9]/)
  assert.equal(existsSync(output), false)
  console.log('PASS pen.dev requires authentication and Bridge persists the failed delegation')
} finally {
  bridge?.close()
  rmSync(root, { recursive: true, force: true })
}
