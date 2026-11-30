import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../src/core/bridge.ts'
import { runNext } from '../src/tasks/runner.ts'
import { completeWithXai } from '../src/adapters/xai-api-worker.ts'

const worker = fileURLToPath(new URL('../src/adapters/xai-api-worker.ts', import.meta.url))

test('xAI API Worker sends the literal task and persists the assistant text', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-xai-test-'))
  const requests: Array<{ url?: string, authorization?: string, body: any }> = []
  let status = 200
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({ url: req.url, authorization: req.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString()) })
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'grok result' }, finish_reason: 'stop' }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const env = { XAI_API_KEY: 'fixture-key', XAI_MODEL: 'grok-fixture',
    XAI_BASE_URL: `http://127.0.0.1:${address.port}/v1` }
  const bridge = new Bridge(':memory:', { peer: ['smoke'], grok: ['smoke'] }, ['grok'])
  try {
    const targets = new Map([['grok', { command: process.execPath, args: [worker], cwd: directory, timeoutMs: 5000, env }]])
    const task = bridge.delegate('peer', 'smoke', 'grok', 'literal $(task)', 'fixture')
    assert.equal(await runNext(bridge.tasks, targets), true)
    const result = bridge.taskStatus('peer', task.id)
    assert.equal(result.status, 'succeeded')
    assert.equal(result.result, 'grok result')
    assert.equal(requests[0].url, '/v1/chat/completions')
    assert.equal(requests[0].authorization, 'Bearer fixture-key')
    assert.deepEqual(requests[0].body, { model: 'grok-fixture', stream: false,
      messages: [{ role: 'user', content: 'literal $(task)' }] })

    status = 429
    const failed = bridge.delegate('peer', 'smoke', 'grok', 'second', 'fixture-2')
    assert.equal(await runNext(bridge.tasks, targets), true)
    assert.equal(bridge.taskStatus('peer', failed.id).status, 'failed')
  } finally {
    bridge.close()
    server.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('xAI API Worker rejects unsafe endpoints and missing configuration before sending', async () => {
  const base = { XAI_API_KEY: 'k', XAI_MODEL: 'grok-fixture' }
  await assert.rejects(completeWithXai('hi', { ...base, XAI_BASE_URL: 'http://example.com/v1' }), /HTTPS/)
  await assert.rejects(completeWithXai('hi', { ...base, XAI_BASE_URL: 'https://u:p@api.x.ai/v1' }), /HTTPS/)
  await assert.rejects(completeWithXai('hi', { XAI_MODEL: 'grok-fixture' }), /XAI_API_KEY/)
  await assert.rejects(completeWithXai('hi', { XAI_API_KEY: 'k' }), /XAI_MODEL/)
  await assert.rejects(completeWithXai('  ', base), /empty/)
})
