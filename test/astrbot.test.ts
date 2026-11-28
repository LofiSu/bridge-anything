import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { Bridge } from '../src/core/bridge.ts'
import { runNext } from '../src/tasks/runner.ts'

test('AstrBot Worker calls the chat API and persists only the completed assistant text', async () => {
  const requests: unknown[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { message: string }
    requests.push({ method: request.method, url: request.url, authorization: request.headers.authorization, body })
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    response.write(': heartbeat\r\n\r\ndata: {"type":"plain","chain_type":"tool_call","data":"metadata"}\n\n')
    const text = Buffer.from('data: {"type":"plain","data":"你好"}\r\n\r\n')
    response.write(text.subarray(0, text.indexOf(Buffer.from('你')) + 1))
    response.write(text.subarray(text.indexOf(Buffer.from('你')) + 1))
    response.end(body.message === 'complete' ? 'data: {"type":"end"}\n\n' : '')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const bridge = new Bridge(':memory:', { peer: ['smoke'], astrbot: ['smoke'] }, ['astrbot'])
  try {
    const targets = new Map([['astrbot', {
      command: process.execPath,
      args: [fileURLToPath(new URL('../src/adapters/astrbot-worker.ts', import.meta.url))],
      cwd: process.cwd(),
      timeoutMs: 5000,
      env: { ASTRBOT_API_URL: `http://127.0.0.1:${address.port}`, ASTRBOT_API_KEY: 'fixture', ASTRBOT_USERNAME: 'bridge-worker' },
    }]])
    const completed = bridge.delegate('peer', 'smoke', 'astrbot', 'complete', 'complete')
    assert.equal(await runNext(bridge.tasks, targets), true)
    assert.equal(bridge.taskStatus('peer', completed.id).status, 'succeeded')
    assert.equal(bridge.taskStatus('peer', completed.id).result, '你好')
    assert.deepEqual(requests[0], {
      method: 'POST', url: '/api/v1/chat', authorization: 'Bearer fixture',
      body: { username: 'bridge-worker', message: 'complete', enable_streaming: false },
    })
    const cutoff = bridge.delegate('peer', 'smoke', 'astrbot', 'cutoff', 'cutoff')
    assert.equal(await runNext(bridge.tasks, targets), true)
    assert.equal(bridge.taskStatus('peer', cutoff.id).status, 'failed')
  } finally {
    bridge.close()
    server.close()
  }
})
