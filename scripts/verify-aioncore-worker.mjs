import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../dist/core/bridge.js'
import { join } from 'node:path'
const base = new URL(process.argv[2])
if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.href !== base.origin + '/') {
  throw new Error('Pass a temporary local AionCore HTTP origin')
}
const marker = randomUUID()
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  if (req.url.endsWith('/models')) return res.end(JSON.stringify({data:[{id:'fixture'}]}))
  if (!req.url.endsWith('/chat/completions')) return res.writeHead(404).end()
  const input = JSON.parse(body)
  assert.equal(input.stream, true)
  res.setHeader('content-type', 'text/event-stream')
  for (const choice of [
    { delta: { role: 'assistant', content: marker }, finish_reason: null },
    { delta: {}, finish_reason: 'stop' },
  ]) {
    const frame = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, ...choice }] }
    res.write('data: ' + JSON.stringify(frame) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
})
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
async function api(path, payload) {
  const res = await fetch(new URL(path, base), payload ? {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)} : {})
  const body = await res.json()
  if (!res.ok || !body.success) throw new Error(path + ' ' + JSON.stringify(body))
  return body.data
}
const directory = mkdtempSync(join(tmpdir(), 'bridge-aioncore-'))
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const adapter = fileURLToPath(new URL('../dist/adapters/aioncore-worker.js', import.meta.url))
const grants = { aionui: ['smoke'], peer: ['smoke'] }
const bridge = new Bridge(database, grants, ['aionui'])
try {
  const provider = await api('/api/providers', {
    platform: 'openai', name: 'Bridge fixture',
    base_url: 'http://127.0.0.1:' + server.address().port + '/v1',
    api_key: 'fixture', models: ['fixture'],
  })
  writeFileSync(config, JSON.stringify({ database, grants, commands: { aionui: {
    command: process.execPath, args: [adapter, base.origin, provider.id, 'fixture'],
    cwd: directory, timeoutMs: 20_000,
  } } }), { mode: 0o600 })
  const task = bridge.delegate('peer', 'smoke', 'aionui', 'Reply with ' + marker, 'live')
  await promisify(execFile)(process.execPath, [cli, 'worker', config, '--once'], { timeout: 25_000 })
  const result = bridge.taskStatus('peer', task.id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.equal(result.result, marker)
  console.log('PASS native AionCore accepted the Bridge task and Bridge persisted the matching turn reply')
} finally {
  server.closeAllConnections()
  server.close()
  bridge.close()
  rmSync(directory, { recursive: true, force: true })
}
