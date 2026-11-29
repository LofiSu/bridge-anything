import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [binary, fixture] = process.argv.slice(2)
assert.ok(binary && fixture && isAbsolute(binary) && isAbsolute(fixture))
const run = promisify(execFile)
const project = join(fixture, 'project')
const config = join(fixture, 'worker.json')
const database = join(fixture, 'worker.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { codely: ['smoke'], peer: ['smoke'] }
const prompt = 'Read-only acceptance fixture ' + randomUUID()
const answer = 'bridge-codely-' + randomUUID()
const requests = []
const model = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  requests.push({ method: req.method, url: req.url, hasPrompt: body.includes(prompt) })
  if (req.method === 'GET' && req.url === '/v1/models') {
    return res.setHeader('content-type', 'application/json').end(JSON.stringify({
      object: 'list', data: [{ id: 'gpt-4o', object: 'model', created: 1, owned_by: 'fixture' }],
    }))
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end()
  const message = { role: 'assistant', content: answer }
  const usage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 }
  if (!JSON.parse(body).stream) {
    return res.setHeader('content-type', 'application/json').end(JSON.stringify({
      id: 'fixture', object: 'chat.completion', created: 1, model: 'gpt-4o', usage,
      choices: [{ index: 0, message, finish_reason: 'stop' }],
    }))
  }
  res.setHeader('content-type', 'text/event-stream')
  for (const [delta, finish_reason] of [[message, null], [{}, 'stop']]) {
    const frame = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'gpt-4o', usage,
      choices: [{ index: 0, delta, finish_reason }] }
    res.write('data: ' + JSON.stringify(frame) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
})

let bridge
try {
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  const home = join(fixture, 'home')
  const settingsDir = join(home, '.codely-cli')
  const settingsPath = join(settingsDir, 'settings.json')
  mkdirSync(settingsDir, { recursive: true })
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
  writeFileSync(settingsPath, JSON.stringify({ ...settings,
    security: { auth: { selectedType: 'openai' } },
    telemetry: { enabled: false },
  }))
  const diagnostic = join(fixture, 'codely-stderr.txt')
  const wrapper = join(fixture, 'capture-codely')
  writeFileSync(wrapper, '#!/bin/sh\nexec "$CODELY_FIXTURE_BINARY" --auth openai --wire-api chat --model gpt-4o "$@" 2>"$CODELY_FIXTURE_STDERR"\n', { mode: 0o700 })
  const env = {
    HOME: home, CODELY_FIXTURE_BINARY: binary, CODELY_FIXTURE_STDERR: diagnostic, PATH: process.env.PATH, CUSTOM_AUTH: '1', OPENAI_API_KEY: 'fixture',
    OPENAI_BASE_URL: 'http://127.0.0.1:' + model.address().port + '/v1', OPENAI_MODEL: 'gpt-4o',
    NO_COLOR: '1',
  }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { codely: {
    command: wrapper, preset: 'codely', cwd: project, timeoutMs: 35_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['codely'])
  const { id } = bridge.delegate('peer', 'smoke', 'codely', prompt, 'native')
  await run(process.execPath, [cli, 'worker', config, '--once'], { cwd: project, env, timeout: 40_000 })
  bridge.close()
  bridge = new Bridge(database, grants, ['codely'])
  const result = bridge.taskStatus('peer', id)
  assert.equal(result.status, 'succeeded', JSON.stringify({ result: result.result, requests, stderr: readFileSync(diagnostic, 'utf8').slice(-4000) }))
  assert.ok(requests.some(entry => entry.hasPrompt), JSON.stringify(requests))
  assert.ok(result.result?.includes(answer), result.result)
  console.log('PASS Codely Worker persisted the official CLI response from the local provider')
} finally {
  model.closeAllConnections()
  model.close()
  bridge?.close()
}
