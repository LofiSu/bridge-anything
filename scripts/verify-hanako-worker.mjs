import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [launcher, port] = process.argv.slice(2)
if (!launcher || !isAbsolute(launcher) || !/^\d+$/.test(port ?? '') || Number(port) < 1 || Number(port) > 65535) {
  throw new Error('Usage: node scripts/verify-hanako-worker.mjs <absolute hana-server executable> <unused loopback port>')
}
const base = new URL(`http://127.0.0.1:${port}`)
const directory = mkdtempSync(join(tmpdir(), 'bridge-hanako-worker-'))
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const token = randomUUID()
const marker = 'BRIDGE_HANAKO_' + randomUUID()
const prompt = 'Reply with exactly ' + marker
let sawPrompt = false
const model = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const matched = Buffer.concat(chunks).toString().includes(prompt)
  sawPrompt ||= matched
  res.setHeader('content-type', 'text/event-stream')
  for (const [delta, finish_reason] of [[{ role: 'assistant', content: matched ? marker : '{}' }, null], [{}, 'stop']]) {
    const event = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta, finish_reason }] }
    res.write(`data: ${JSON.stringify(event)}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})
const request = (path, method = 'GET', body) => fetch(new URL(path, base), {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  redirect: 'error', signal: AbortSignal.timeout(3000),
})
const configure = async (path, body) => {
  const response = await request(path, 'PUT', body)
  assert.ok(response.ok, `HanaAgent could not configure the fixture at ${path}: HTTP ${response.status}`)
}

let hana
let exited
let bridge
try {
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  hana = spawn(launcher, [], {
    env: { PATH: process.env.PATH, HANA_HOME: join(directory, 'hana'), HANA_PORT: port, HANA_TOKEN: token },
    stdio: 'ignore',
  })
  await once(hana, 'spawn')
  exited = once(hana, 'exit')
  let ready = false
  for (let attempt = 0; attempt < 40 && hana.exitCode === null; attempt++) {
    const health = await request('/api/health').catch(() => undefined)
    if (health?.ok) {
      ready = true
      break
    }
    await delay(250)
  }
  assert.ok(ready, 'isolated HanaAgent server did not become ready')
  await configure('/api/config', { providers: { bridgefixture: {
    display_name: 'Bridge Fixture', base_url: `http://127.0.0.1:${model.address().port}/v1`,
    api: 'openai-completions', api_key: 'fixture',
    models: [{ id: 'fixture', context: 128000, maxOutput: 4096, image: false, reasoning: false }],
  } } })
  await configure('/api/agents/hanako/config', { models: { chat: { id: 'fixture', provider: 'bridgefixture' } } })

  const database = join(directory, 'bridge.sqlite')
  const config = join(directory, 'bridge.json')
  const grants = { hanako: ['smoke'], peer: ['smoke'] }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { hanako: {
    command: process.execPath, args: [join(dist, 'adapters/hanako-worker.js')], cwd: directory,
    timeoutMs: 40_000, inheritEnv: ['HANA_API_URL', 'HANA_TOKEN'],
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['hanako'])
  const task = bridge.delegate('peer', 'smoke', 'hanako', prompt, 'hanako-worker')
  await promisify(execFile)(process.execPath, [join(dist, 'cli.js'), 'worker', config, '--once'], {
    env: { HANA_API_URL: base.origin, HANA_TOKEN: token }, timeout: 45_000,
  })
  const result = bridge.taskStatus('peer', task.id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.equal(result.result.trim(), marker)
  assert.ok(sawPrompt, 'fixture did not receive the delegated prompt')
  console.log('PASS HanaAgent Worker delegated the prompt and persisted the streamed reply')
} finally {
  if (exited && hana.exitCode === null && hana.signalCode === null) {
    hana.kill('SIGTERM')
    if (!await Promise.race([exited.then(() => true), delay(2000, false, { ref: false })])) {
      hana.kill('SIGKILL')
      await exited
    }
  }
  model.close()
  model.closeAllConnections()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
