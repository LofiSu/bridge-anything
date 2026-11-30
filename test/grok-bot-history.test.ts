import { assertFilteredArchive } from './projection-fixture.ts'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import WebSocket, { WebSocketServer } from 'ws'
import { GrokBotReader, GrokBotRpc } from '../src/archive/grok-bot.ts'

async function fixture(handle: (method: string, params: Record<string, unknown>) => unknown) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const methods: string[] = []
  server.on('connection', (socket, request) => {
    assert.equal(request.headers.cookie, 'sso=fixture')
    assert.equal(request.headers.origin, 'https://grok.com')
    let hello = false
    socket.on('message', raw => {
      const value = JSON.parse(raw.toString())
      if (!hello) {
        assert.deepEqual(value, { protocol_version: '1.0.0', kind: 'bot_client', capabilities: [] })
        hello = true; socket.send(JSON.stringify({ protocol_version: '1.0.0' })); return
      }
      methods.push(value.method)
      const result = handle(value.method, value.params)
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: value.id + 1000, result: { ignored: true } }))
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: value.id, ...(result instanceof Error ? { error: { message: result.message } } : { result }) }))
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fixture address')
  const rpc = new GrokBotRpc('sso=fixture', (url, options) => {
    assert.equal(url, 'wss://grok.com/ws/bot/')
    assert.equal(options.followRedirects, false)
    return new WebSocket(`ws://127.0.0.1:${address.port}`, options)
  }, 1000)
  return { rpc, methods, close: async () => { rpc.close(); for (const client of server.clients) client.terminate(); await new Promise<void>(resolve => server.close(() => resolve())) } }
}
const entry = (seq: number, kind: string, body: object) => ({ seq, entryId: `entry-${seq}`, entryKind: kind, body: Buffer.from(JSON.stringify(body)).toString('base64') })

test('Grok Bot uses read-only RPC, correlates responses and preserves paginated entries and attachments', async () => {
  const f = await fixture((method, params) => {
    if (method === 'bot.roster') return { agents: [{ agentId: 'bot-1', name: 'Fixture' }] }
    if (method === 'bot.transcript.offbox') return params.cursor ? { entries: [
      entry(3, 'user-attachment', { timestampMs: 3000, file_path: '/remote/file.png', file_name: 'photo.png', byteSize: 3 }),
    ] } : { entries: [entry(2, 'send-message', { timestampMs: 2000, message: { type: 'text', content: 'answer' } }), entry(1, 'message', { role: 'user', content: 'question', timestampMs: 1000 })], nextCursor: 'page-2' }
    if (method === 'bot.command') {
      assert.equal(params.name, 'readAttachmentChunk')
      return { totalSize: 3, bytesBase64: Buffer.from('abc').toString('base64') }
    }
    throw new Error('unexpected method')
  })
  try {
    const reader = new GrokBotReader(f.rpc)
    const roster = await reader.roster()
    const result = await reader.read(roster[0])
    assert.equal(result.conversation.id, 'bot-1')
    assert.deepEqual(result.conversation.messages.map(m => m.id), ['entry-1', 'entry-2', 'entry-3'])
    assert.equal(result.conversation.messages[1].content, 'answer')
    assert.equal(result.attachments[0].path, '/remote/file.png')
    const chunk = await reader.chunk('bot-1', '/remote/file.png', 0, 3)
    assert.equal(chunk.totalSize, 3); assert.equal(chunk.bytes.toString(), 'abc')
    await assert.rejects(f.rpc.call('bot.command', { agentId: 'bot-1', name: 'sendMessage', args: {} }), /not allowed/)
    assert.ok(f.methods.every(method => ['bot.roster', 'bot.transcript.offbox', 'bot.command'].includes(method)))
  } finally { await f.close() }
})

test('Grok Bot fails visibly for cursor loops, malformed bodies and RPC errors without echoing source errors', async () => {
  const f = await fixture((method, params) => {
    if (method === 'bot.roster') return new Error('private credential details')
    return { entries: [entry(1, 'message', { role: 'user', content: 'one' })], nextCursor: 'loop' }
  })
  try {
    const reader = new GrokBotReader(f.rpc)
    await assert.rejects(reader.roster(), error => { assert.equal((error as Error).message, 'Grok Bot RPC failed'); return true })
    await assert.rejects(reader.read({ agentId: 'bot-1' }), /cursor/)
  } finally { await f.close() }
  const bad = await fixture(() => ({ entries: [{ seq: 1, entryKind: 'message', body: 'not base64' }] }))
  try { await assert.rejects(new GrokBotReader(bad.rpc).read({ agentId: 'bot-1' }), /body/) } finally { await bad.close() }
})

test('Grok Bot bounds aggregate encoded history before duplicating decoded records', async () => {
  const f = await fixture((_method, params) => ({ entries: Array.from({ length: 60 }, (_, i) => entry((params.cursor ? 60 : 0) + i, 'message', { role: 'assistant', content: 'x'.repeat(60_000) })), ...(params.cursor ? {} : { nextCursor: 'more' }) }))
  try { await assert.rejects(new GrokBotReader(f.rpc).read({ agentId: 'large' }), /history size/) } finally { await f.close() }
})

test('Grok Bot preserves exact decimal-string sequence order and millisecond timestamps', async () => {
  const first = entry(1, 'message', { role: 'user', content: 'first', timestampMs: '1700000000000' })
  const second = entry(2, 'message', { role: 'assistant', content: 'second' })
  const f = await fixture(() => ({ entries: [{ ...second, seq: '9007199254740994' }, { ...first, seq: '9007199254740993' }] }))
  try {
    const result = await new GrokBotReader(f.rpc).read({ agentId: 'bot-1' })
    assert.deepEqual(result.conversation.messages.map(m => m.content), ['first', 'second'])
    assert.equal(result.conversation.messages[0].timestamp, '2023-11-14T22:13:20.000Z')
  } finally { await f.close() }
})

test('Grok Bot accepts a zero-byte attachment response', async () => {
  const f = await fixture(() => ({ totalSize: 0, bytesBase64: '' }))
  try {
    const result = await new GrokBotReader(f.rpc).chunk('bot-1', '/empty', 0, 1)
    assert.equal(result.totalSize, 0); assert.equal(result.bytes.length, 0)
  } finally { await f.close() }
})

test('Grok Bot filters structured fallbacks and encoded raw shadows, preserving unchanged bytes', async () => {
  const plain = '{"apiKey":"BOT_PLAIN_EXAMPLE"}'
  const unchanged = entry(5, 'message', { role: 'user', content: plain })
  const entries = [
    entry(1, 'message', { role: 'assistant', content: { apiKey: 'BOT_CONTENT_CANARY', count: 1 } }),
    entry(2, 'message', { richText: { password: 'BOT_RICH_CANARY', text: 'fixture' } }),
    entry(3, 'send-message', { message: { type: 'text', content: { accessToken: 'BOT_SEND_CANARY' }, usage: { inputTokens: 42 } } }),
    entry(4, 'runtime-event', { credential: 'BOT_EVENT_CANARY', count: 2 }),
    unchanged,
    entry(6, 'send-message', { message: { type: 'text', content: '{"secret":"SEND_PLAIN_EXAMPLE"}' } }),
    entry(7, 'message', { richText: '{"secret":"RICHTEXT_PLAIN_EXAMPLE"}' }),
  ]
  const f = await fixture(() => ({ entries }))
  try {
    const result = await new GrokBotReader(f.rpc).read({ agentId: 'fixture' })
    assert.match(result.conversation.messages[2].content, /"inputTokens":42/)
    assert.equal(result.conversation.messages[4].content, plain)
    assert.equal(result.conversation.messages[5].content, '{"secret":"SEND_PLAIN_EXAMPLE"}')
    assert.equal(result.conversation.messages[6].content, JSON.stringify('{"secret":"RICHTEXT_PLAIN_EXAMPLE"}'))
    const raw = result.conversation.raw as { entries: Record<string, unknown>[] }
    for (let i = 0; i < 4; i++) {
      const messageRaw = result.conversation.messages[i].raw as Record<string, unknown>
      assert.equal(messageRaw.originalBytesRetained, false)
      assert.equal(raw.entries[i].originalBytesRetained, false)
      assert.deepEqual(JSON.parse(Buffer.from(String(messageRaw.body), 'base64').toString()), messageRaw.decodedBody)
    }
    assert.equal(raw.entries[4].body, unchanged.body)
    assert.equal(raw.entries[4].originalBytesRetained, undefined)
    assertFilteredArchive(result.conversation, ['BOT_CONTENT_CANARY', 'BOT_RICH_CANARY', 'BOT_SEND_CANARY', 'BOT_EVENT_CANARY'], plain)
  } finally { await f.close() }
})
