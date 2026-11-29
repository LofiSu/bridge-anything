import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [binary] = process.argv.slice(2)
assert.ok(binary && isAbsolute(binary), 'Pass the absolute Paimon executable path')
const run = promisify(execFile)
const dir = mkdtempSync(join(tmpdir(), 'bridge-paimon-'))
const cwd = join(dir, 'workspace')
const config = join(dir, 'bridge.json')
const database = join(dir, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { paimon: ['smoke'], peer: ['smoke'] }
const prompt = 'Perform the Bridge Paimon acceptance task'
const answer = 'Paimon completed the Bridge task'
const env = { HOME: dir, PAIMON_CONFIG_HOME: dir, PATH: process.env.PATH }
let sawPrompt = false
const model = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    return response.writeHead(404).end()
  }
  let body = ''
  for await (const chunk of request) body += chunk
  sawPrompt ||= body.includes(prompt)
  const base = { id: 'fixture', created: 1, model: 'gpt-4o-mini' }
  const message = { role: 'assistant', content: answer }
  if (!JSON.parse(body).stream) {
    return response.setHeader('content-type', 'application/json').end(JSON.stringify({
      ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: 'stop' }],
    }))
  }
  response.setHeader('content-type', 'text/event-stream')
  for (const [delta, finish_reason] of [[message, null], [{}, 'stop']]) {
    response.write('data: ' + JSON.stringify({
      ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
  }
  response.end('data: [DONE]\n\n')
})

let bridge
try {
  mkdirSync(cwd)
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    model: 'litellm:gpt-4o-mini',
    providers: { litellm: { api_base: 'http://127.0.0.1:' + model.address().port + '/v1', api_key: 'fixture' } },
  }))
  writeFileSync(config, JSON.stringify({ database, grants, commands: { paimon: {
    command: binary, preset: 'paimon', cwd, timeoutMs: 25_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['paimon'])
  const { id } = bridge.delegate('peer', 'smoke', 'paimon', prompt, 'native')
  await run(process.execPath, [cli, 'worker', config, '--once'], { cwd, env, timeout: 30_000 })
  bridge.close()
  bridge = new Bridge(database, grants, ['paimon'])
  const task = bridge.taskStatus('peer', id)
  assert.equal(task.status, 'succeeded', JSON.stringify(task))
  assert.ok(sawPrompt, 'The configured provider did not receive the delegated task')
  assert.equal(task.result?.trim(), answer)
  console.log('PASS Native Paimon completed a delegated task and Bridge persisted its answer')
} finally {
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
