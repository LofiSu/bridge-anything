import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../src/core/bridge.ts'
import { runNext } from '../src/tasks/runner.ts'

test('Paseo Worker passes the prompt literally and persists only the structured reply', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-paseo-test-'))
  const executable = join(directory, 'paseo')
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(executable, `#!${process.execPath}
const [command, providerFlag, provider, timeoutFlag, duration, format, schemaFlag, schema, separator, prompt] = process.argv.slice(2)
const revision = JSON.parse(schema)
if (command !== 'run' || providerFlag !== '--provider' || provider !== 'claude' ||
    timeoutFlag !== '--wait-timeout' || duration !== '60s' || format !== '--json' ||
    schemaFlag !== '--output-schema' || revision.properties.reply.type !== 'string' ||
    separator !== '--' || prompt !== '--literal\\n中文') process.exit(2)
if (JSON.parse(schema).$schema !== 'http://json-schema.org/draft-07/schema#') process.exit(3)
console.log(JSON.stringify({ reply: 'Assistant reply' }))
`, { mode: 0o755 })
  const bridge = new Bridge(':memory:', { peer: ['demo'], paseo: ['demo'] }, ['paseo'])
  t.after(() => bridge.close())
  const task = bridge.delegate('peer', 'demo', 'paseo', '--literal\n中文', 'request')
  await runNext(bridge.tasks, new Map([['paseo', {
    command: process.execPath, cwd: directory, timeoutMs: 5000, promptMode: 'argument',
    args: [fileURLToPath(new URL('../src/adapters/paseo-worker.ts', import.meta.url)), executable, 'claude'],
  }]]))
  const result = bridge.taskStatus('peer', task.id)
  assert.equal(result.status, 'succeeded')
  assert.equal(result.result, 'Assistant reply')
})
