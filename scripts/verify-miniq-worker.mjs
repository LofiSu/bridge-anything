import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [binary, daemonBinary] = process.argv.slice(2)
assert.ok(binary && daemonBinary && isAbsolute(binary) && isAbsolute(daemonBinary),
  'Pass the absolute miniq and miniq-daemon paths')
const dir = mkdtempSync(join(tmpdir(), 'bridge-miniq-worker-'))
const data = join(dir, 'data')
const project = join(dir, 'project')
const database = join(dir, 'bridge.sqlite')
const config = join(dir, 'bridge.json')
const grants = { miniq: ['smoke'], peer: ['smoke'] }
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const prompt = 'Bridge native miniQ Worker delegation'
const answer = 'miniQ completed the Bridge task'
let received = false
const model = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    return response.writeHead(404).end()
  }
  let body = ''
  for await (const chunk of request) body += chunk
  received ||= body.includes(prompt)
  const base = { id: 'fixture', created: 1, model: 'fixture' }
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

let daemon, daemonDone, bridge
try {
  mkdirSync(data)
  mkdirSync(project)
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  const env = { ...process.env, HOME: dir, MINIQ_DATA_DIR: data }
  writeFileSync(join(data, 'settings.json'), JSON.stringify({
    approvalMode: 'alwaysAsk',
    provider: { baseUrl: 'http://127.0.0.1:' + model.address().port + '/v1',
      apiKey: 'fixture', model: 'fixture', apiProtocol: 'chat_completions' },
  }))
  daemon = spawn(daemonBinary, [], { cwd: project, env, stdio: ['ignore', 'ignore', 'inherit'] })
  daemonDone = once(daemon, 'close')
  await Promise.race([
    daemonDone.then(() => { throw new Error('miniQ daemon exited during startup') }),
    (async () => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (existsSync(join(data, 'daemon.json'))) return
        await delay(100)
      }
      throw new Error('miniQ daemon did not publish its connection info')
    })(),
  ])
  writeFileSync(config, JSON.stringify({ database, grants, commands: { miniq: {
    command: binary, preset: 'miniq', cwd: project, timeoutMs: 45_000, inheritEnv: ['HOME', 'MINIQ_DATA_DIR'],
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['miniq'])
  const { id } = bridge.delegate('peer', 'smoke', 'miniq', prompt, 'native')
  await promisify(execFile)(process.execPath, [cli, 'worker', config, '--once'], { env, timeout: 50_000 })
  bridge.close()
  bridge = new Bridge(database, grants, ['miniq'])
  const result = bridge.taskStatus('peer', id)
  assert.equal(result.status, 'succeeded', JSON.stringify(result))
  assert.ok(received, 'The loopback model did not receive the delegated task')
  assert.equal(result.result?.trim(), answer)
  console.log('PASS Native miniQ CLI completed the delegated task and Bridge persisted its answer')
} finally {
  daemon?.kill()
  await daemonDone?.catch(() => {})
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
