import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [port] = process.argv.slice(2)
if (!/^\d+$/.test(port ?? '')) {
  throw new Error('Usage: node scripts/verify-alma-worker.mjs <isolated Alma server port>')
}
const alma = new URL(`http://127.0.0.1:${port}`)
const marker = 'BRIDGE_ALMA_' + randomUUID()
const prompt = 'Reply with exactly ' + marker
const model = 'gpt-4o'
let sawPrompt = false
const fixture = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const matches = Buffer.concat(chunks).toString('utf8').includes(prompt)
  sawPrompt ||= matches
  res.setHeader('content-type', 'text/event-stream')
  const text = matches ? marker : '{}'
  for (const [delta, finish_reason] of [[{ role: 'assistant', content: text }, null], [{}, 'stop']]) {
    const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason }] }
    res.write(`data: ${JSON.stringify(chunk)}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})

const request = async (path, method, body) => {
  const response = await fetch(new URL(path, alma), {
    method, body: body && JSON.stringify(body),
    headers: body && { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5000),
  })
  assert.ok(response.ok, `Alma ${method} ${path} returned HTTP ${response.status}`)
  return response
}
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'bridge-alma-worker-'))
let provider
let bridge
try {
  fixture.listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  provider = await (await request('/api/providers', 'POST', {
    name: marker, type: 'openrouter', models: [model], apiKey: 'fixture',
    baseURL: `http://127.0.0.1:${fixture.address().port}/v1`,
  })).json()
  assert.ok(provider.id, 'Alma did not return an isolated fixture provider ID')

  const database = join(directory, 'bridge.sqlite')
  const config = join(directory, 'bridge.json')
  const grants = { peer: ['smoke'], alma: ['smoke'] }
  writeFileSync(config, JSON.stringify({
    database, grants,
    commands: {
      alma: {
        command: process.execPath,
        args: [join(dist, 'adapters/alma-worker.js')],
        cwd: directory, timeoutMs: 45_000,
        inheritEnv: ['ALMA_API_URL', 'ALMA_MODEL'],
      },
    },
  }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['alma'])
  const task = bridge.delegate('peer', 'smoke', 'alma', prompt, 'alma-worker')
  await promisify(execFile)(process.execPath, [join(dist, 'cli.js'), 'worker', config, '--once'], {
    env: { ALMA_API_URL: alma.origin, ALMA_MODEL: `${provider.id}:${model}` }, timeout: 50_000,
  })
  const result = bridge.taskStatus('peer', task.id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.equal(result.result, marker)
  assert.ok(sawPrompt, 'fixture did not receive the delegated prompt')
  console.log('PASS Alma Worker delegated the prompt and returned the persisted fixture reply')
} finally {
  try {
    if (provider?.id) await request(`/api/providers/${encodeURIComponent(provider.id)}`, 'DELETE')
  } finally {
    fixture.close()
    fixture.closeAllConnections()
    bridge?.close()
    rmSync(directory, { recursive: true, force: true })
  }
}
