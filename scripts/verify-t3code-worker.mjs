import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [t3, model = 'gpt-6.2-sol', port = '31991'] = process.argv.slice(2)
if (!t3 || !isAbsolute(t3) || !/^[a-zA-Z0-9._-]+$/.test(model) || !/^\d{4,5}$/.test(port) || Number(port) > 65535) {
  throw new Error('Usage: node scripts/verify-t3code-worker.mjs <absolute T3 executable> [Codex model] [loopback port]')
}
const run = promisify(execFile)
const directory = mkdtempSync(join(tmpdir(), 'bridge-t3code-native-'))
const project = join(directory, 'project')
const codexHome = join(directory, 'codex')
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const worker = fileURLToPath(new URL('../dist/adapters/t3code-worker.js', import.meta.url))
const grants = { t3code: ['smoke'], peer: ['smoke'] }
const marker = randomUUID()
let requested = false
const fixture = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    res.writeHead(404).end()
    return
  }
  let body = ''
  for await (const chunk of req) body += chunk
  if (body.includes(marker)) requested = true
  const part = { type: 'output_text', text: marker, annotations: [] }
  const item = { id: 'msg_bridge', type: 'message', role: 'assistant', status: 'completed', content: [part] }
  const response = { id: 'resp_bridge', object: 'response', created_at: 1, model,
    status: 'completed', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
  let sequence = 0
  const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`)
  const location = { item_id: item.id, output_index: 0, content_index: 0 }
  res.setHeader('content-type', 'text/event-stream')
  event('response.created', { response: { ...response, status: 'in_progress', output: [] } })
  event('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } })
  event('response.content_part.added', { ...location, part: { ...part, text: '' } })
  event('response.output_text.delta', { ...location, delta: marker, logprobs: [] })
  event('response.output_text.done', { ...location, text: marker, logprobs: [] })
  event('response.content_part.done', { ...location, part })
  event('response.output_item.done', { output_index: 0, item })
  event('response.completed', { response: { ...response, output: [item] } })
  res.end()
})

let server, exited, bridge
const env = { HOME: directory, T3CODE_HOME: join(directory, 't3'), CODEX_HOME: codexHome,
  PATH: process.env.PATH, NO_PROXY: '127.0.0.1,localhost' }
try {
  mkdirSync(project)
  mkdirSync(codexHome)
  fixture.listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  writeFileSync(join(codexHome, 'config.toml'), `model = "${model}"
model_provider = "bridge-fixture"
check_for_update_on_startup = false
approval_policy = "never"
sandbox_mode = "read-only"

[model_providers.bridge-fixture]
name = "Bridge fixture"
base_url = "http://127.0.0.1:${fixture.address().port}/v1"
wire_api = "responses"
requires_openai_auth = false
`)
  await run('git', ['init', '-q', project], { env, timeout: 5000 })
  await run(t3, ['project', 'add', project], { env, cwd: project, timeout: 10_000 })
  server = spawn(t3, ['serve', '--mode', 'desktop', '--host', '127.0.0.1', '--port', port,
    '--no-browser', project], { cwd: project, env, stdio: 'ignore' })
  exited = new Promise(resolve => {
    server.once('error', resolve)
    server.once('close', resolve)
  })
  const deadline = Date.now() + 45_000
  let ready = false
  while (!ready && !server.killed && server.exitCode === null && Date.now() < deadline) {
    ready = await run(t3, ['thread', 'list', '--json'], { env, cwd: project, timeout: 3000 })
      .then(() => true, () => false)
    if (!ready) await delay(200)
  }
  assert.ok(ready, 'Isolated T3 server did not start')
  writeFileSync(config, JSON.stringify({ database, grants, commands: { t3code: {
    command: process.execPath, args: [worker, t3, 'codex', model], cwd: project,
    timeoutMs: 90_000, stopGraceMs: 1000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['t3code'])
  const task = bridge.delegate('peer', 'smoke', 't3code', 'Reply with exactly ' + marker, 'native')
  await run(process.execPath, [cli, 'worker', config, '--once'], { env, cwd: project, timeout: 100_000 })
  const result = bridge.taskStatus('peer', task.id)
  assert.ok(requested, 'T3 Code did not call the local model with the delegated task')
  assert.equal(result.status, 'succeeded', result.result)
  assert.equal(result.result, marker)
  console.log('PASS T3 Code delegated to Codex and Bridge persisted the exact local model reply')
} finally {
  if (server?.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM')
    const forceStop = setTimeout(() => server.kill('SIGKILL'), 5000)
    await exited
    clearTimeout(forceStop)
  }
  fixture.closeAllConnections()
  fixture.close()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true, maxRetries: 8 })
}
