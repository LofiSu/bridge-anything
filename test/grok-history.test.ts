import { assertFilteredArchive } from './projection-fixture.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { GrokChatReader, GrokHttp, grokCookie } from '../src/archive/grok-http.ts'

const cookie = 'sso=fixture; sso-rw=fixture-rw'

test('Grok chat export paginates and only loads existing response IDs', async () => {
  const calls: { url: string; init?: RequestInit }[] = []
  const http = new GrokHttp(cookie, async (input, init) => {
    const url = String(input); calls.push({ url, init })
    assert.equal(new URL(url).origin, 'https://grok.com')
    assert.equal(new Headers(init?.headers).get('Cookie'), cookie)
    assert.equal(init?.redirect, 'manual')
    if (url.includes('/response-node?')) return Response.json({ responseNodes: [{ responseId: 'r1' }, { responseId: 'r2' }] })
    if (url.endsWith('/load-responses')) {
      assert.deepEqual(JSON.parse(String(init?.body)), { responseIds: ['r1', 'r2'] })
      return Response.json({ responses: [
        { responseId: 'r1', sender: 'human', message: 'question', createTime: '1970-01-01T00:00:01.000Z' },
        { responseId: 'r2', sender: 'assistant', message: 'answer', createTime: '1970-01-01T00:00:02.000Z' },
      ] })
    }
    return Response.json({ conversations: [{ conversationId: 'c1', title: 'A chat' }], nextCursor: 'more' })
  })
  const reader = new GrokChatReader(http)
  const page = await reader.list(5)
  assert.equal(page.nextCursor, 'more')
  const c = await reader.read(page.items[0])
  assert.equal(c.id, 'c1'); assert.equal(c.title, 'A chat')
  assert.deepEqual(c.messages.map(m => [m.id, m.role, m.content]), [['r1', 'user', 'question'], ['r2', 'assistant', 'answer']])
  assert.equal(c.messages[0].timestamp, '1970-01-01T00:00:01.000Z')
  assert.equal(calls.length, 3)
  assert.ok(calls.every(call => !/new|send|create/.test(new URL(call.url).pathname)))
})

test('Grok HTTP retries transient statuses but rejects redirects, unknown paths and error body leakage', async () => {
  let attempts = 0
  const pauses: number[] = []
  const http = new GrokHttp(cookie, async () => {
    attempts++
    if (attempts < 3) return new Response('private upstream details', { status: 429 })
    return Response.json({ conversations: [] })
  }, async ms => { pauses.push(ms) })
  await http.json('/rest/app-chat/conversations?pageSize=5&limit=5')
  assert.equal(attempts, 3); assert.equal(pauses.length, 2)
  await assert.rejects(http.json('//evil.example/rest/app-chat/conversations'), /not allowed/)
  await assert.rejects(http.json('/rest/app-chat/conversations/new', 'POST', {}), /not allowed/)
  const redirect = new GrokHttp(cookie, async () => new Response('private redirect details', { status: 302, headers: { Location: 'https://evil.example' } }))
  await assert.rejects(redirect.json('/rest/app-chat/conversations?pageSize=5&limit=5'), error => {
    assert.equal((error as Error).message, 'Grok HTTP request failed (302)'); return true
  })
})

test('Grok reader rejects incomplete response batches and repeated pagination cursors', async () => {
  const reader = new GrokChatReader(new GrokHttp(cookie, async input => {
    if (String(input).includes('/response-node?')) return Response.json({ responseNodes: [{ responseId: 'missing' }] })
    if (String(input).endsWith('/load-responses')) return Response.json({ responses: [] })
    return Response.json({ conversations: [{ conversationId: 'c1' }], nextCursor: 'same' })
  }))
  await assert.rejects(reader.read({ conversationId: 'c1' }), /incomplete/)
  await assert.rejects(reader.list(5, 'same'), /cursor/)
})

test('Grok cookie validation never echoes credentials and bounded HTTP reads reject oversized responses', async () => {
  assert.equal(grokCookie('sso=fixture; sso-rw=fixture-rw'), cookie)
  for (const value of [undefined, 'sso=secret\r\nInjected: secret', 'authorization=secret', 'sso=']) {
    assert.throws(() => grokCookie(value), error => {
      assert.doesNotMatch((error as Error).message, /secret|Injected/); return true
    })
  }
  let called = false
  assert.throws(() => new GrokHttp('sso=secret\n', async () => { called = true; return Response.json({}) }))
  assert.equal(called, false)
  const http = new GrokHttp(cookie, async () => new Response('x', { headers: { 'content-length': String(20 * 1024 * 1024) } }))
  await assert.rejects(http.json('/rest/app-chat/conversations?pageSize=5&limit=5'), /size/)
})

test('Grok chat timestamps preserve source precision and normalize numeric seconds correctly', async () => {
  const reader = new GrokChatReader(new GrokHttp(cookie, async input => String(input).includes('/response-node?')
    ? Response.json({ responseNodes: [{ responseId: 'r1' }, { responseId: 'r2' }] })
    : Response.json({ responses: [
      { responseId: 'r1', sender: 'human', message: 'one', createTime: 1700000000 },
      { responseId: 'r2', sender: 'assistant', message: 'two', createTime: '2026-12-01T00:00:00.123456Z' },
    ] })))
  const result = await reader.read({ conversationId: 'c1' })
  assert.equal(result.messages[0].timestamp, '2023-11-14T22:13:20.000Z')
  assert.equal(result.messages[1].timestamp, '2026-12-01T00:00:00.123456Z')
})

test('Grok response stream failures do not expose upstream strings', async () => {
  const http = new GrokHttp(cookie, async () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('private upstream secret')) } })))
  await assert.rejects(http.json('/rest/app-chat/conversations?pageSize=5&limit=5'), error => {
    assert.doesNotMatch((error as Error).message, /private|secret/); return true
  })
})

test('Grok chat bounds aggregate history bytes across individually valid response batches', async () => {
  const reader = new GrokChatReader(new GrokHttp(cookie, async (input, init) => {
    if (String(input).includes('/response-node?')) return Response.json({ responseNodes: Array.from({ length: 100 }, (_, i) => ({ responseId: `r${i}` })) })
    const ids = JSON.parse(String(init?.body)).responseIds as string[]
    return Response.json({ responses: ids.map(responseId => ({ responseId, sender: 'assistant', message: 'x'.repeat(100_000) })) })
  }))
  await assert.rejects(reader.read({ conversationId: 'large' }), /history size/)
})

test('discarding failed HTTP response bodies cannot leak their stream error text', async () => {
  for (const status of [302, 401, 503]) {
    const http = new GrokHttp(cookie, async () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('private response body secret')) } }), { status }), async () => {})
    await assert.rejects(http.json('/rest/app-chat/conversations?pageSize=5&limit=5'), error => {
      assert.equal((error as Error).message, `Grok HTTP request failed (${status})`); return true
    })
  }
})

test('Grok HTTP structured fallback follows shared filtering while string examples remain verbatim', async () => {
  const plain = '{"apiKey":"HTTP_PLAIN_EXAMPLE"}'
  const reader = new GrokChatReader(new GrokHttp(cookie, async input => String(input).includes('/response-node?')
    ? Response.json({ responseNodes: [{ responseId: 'object' }, { responseId: 'array' }, { responseId: 'plain' }] })
    : Response.json({ responses: [
      { responseId: 'object', message: { apiKey: 'HTTP_OBJECT_CANARY', usage: { outputTokens: 7 } } },
      { responseId: 'array', message: [{ refreshToken: 'HTTP_ARRAY_CANARY', count: 2 }] },
      { responseId: 'plain', message: plain },
    ] })))
  const result = await reader.read({ conversationId: 'fixture' })
  assert.match(result.messages[0].content, /"outputTokens":7/)
  assert.match(result.messages[1].content, /"count":2/)
  assert.equal(result.messages[2].content, plain)
  assertFilteredArchive(result, ['HTTP_OBJECT_CANARY', 'HTTP_ARRAY_CANARY'], plain)
})
