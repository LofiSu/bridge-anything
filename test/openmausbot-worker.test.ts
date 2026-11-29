import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { runOpenMausBotTurn } from '../src/adapters/openmausbot-worker.ts'

test('OpenMausBot submits once, polls the same thread, and surfaces approval', async () => {
  const calls: unknown[] = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const payload = body ? JSON.parse(body) : undefined
    calls.push([request.method, request.url, request.headers.authorization, payload])
    response.setHeader('content-type', 'application/json')
    if (request.method === 'POST') {
      response.writeHead(202).end(JSON.stringify({
        thread: 'fixture thread',
        status: payload.message === 'approval' ? 'needs_approval' : 'working',
      }))
      return
    }
    response.end(JSON.stringify({ thread: 'fixture thread', reply: 'durable answer' }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = new URL('http://127.0.0.1:' + address.port)
  const path = '/hooks/api/bots/bot-1/messages'
  try {
    assert.equal(await runOpenMausBotTurn(base, 'fixture', 'bot-1', 'hello'), 'durable answer')
    await assert.rejects(runOpenMausBotTurn(base, 'fixture', 'bot-1', 'approval'), /requires approval/)
    assert.deepEqual(calls, [
      ['POST', path, 'Bearer fixture', { message: 'hello', wait: 30 }],
      ['GET', path + '?thread=fixture+thread', 'Bearer fixture', undefined],
      ['POST', path, 'Bearer fixture', { message: 'approval', wait: 30 }],
    ])
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})
