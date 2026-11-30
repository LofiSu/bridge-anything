import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import WebSocket, { WebSocketServer } from 'ws'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Bridge } from '../src/core/bridge.ts'
import { createMcpServer } from '../src/mcp/server.ts'
import { ExportService } from '../src/archive/export.ts'
import { GrokChatReader, GrokHttp } from '../src/archive/grok-http.ts'
import { GrokBotReader, GrokBotRpc } from '../src/archive/grok-bot.ts'

const envName = 'BRIDGE_TEST_GROK_COOKIE'
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'bridge-grok-service-')); chmodSync(root, 0o700)
  const previous = process.env[envName]; process.env[envName] = 'sso=fixture'
  return { root, close: () => { if (previous === undefined) delete process.env[envName]; else process.env[envName] = previous; rmSync(root, { recursive: true, force: true }) } }
}

test('remote export uses named authorized sources and works offline after cookies disappear', async () => {
  const f = fixture()
  let calls = 0
  try {
    const service = new ExportService(f.root, { owner: ['demo'], other: ['other'] }, {
      grok: { kind: 'grok-chat', project: 'demo', account: 'fixture-account', cookieEnv: envName },
    }, { chat: cookie => new GrokChatReader(new GrokHttp(cookie, async input => {
      calls++
      if (String(input).includes('/response-node?')) return Response.json({ responseNodes: [] })
      return Response.json({ conversations: [{ conversationId: 'c1', title: 'fixture' }] })
    })) })
    await assert.rejects(service.exportPage('other', 'demo', 'grok'), /forbidden/)
    assert.equal(calls, 0)
    const result = await service.exportPage('owner', 'demo', 'grok')
    assert.equal(result.exported.length, 1); assert.equal(result.errors.length, 0)
    const bridge = new Bridge(':memory:', { owner: ['demo'] })
    const client = new Client({ name: 'grok-export', version: '1' })
    const server = createMcpServer(bridge, 'owner', service)
    const [local, remote] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(remote); await client.connect(local)
      const viaMcp = await client.callTool({ name: 'export_run', arguments: { project: 'demo', source: 'grok', textOnly: true } })
      assert.notEqual(viaMcp.isError, true)
    } finally { await client.close(); await server.close(); bridge.close() }
    delete process.env[envName]
    assert.equal(service.list('owner', 'demo', 'grok').conversations[0].id, 'c1')
    await assert.rejects(service.exportPage('owner', 'demo', 'grok'), /cookie configuration/)
    assert.equal(service.sources('owner', 'demo')[0].kind, 'grok-chat')
  } finally { f.close() }
})

test('Bot export downloads verified attachment bytes and publishes archive links without credentials', async () => {
  const f = fixture()
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await once(server, 'listening')
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('fixture address')
  const data = Buffer.from('png-fixture')
  let failChunks = false
  server.on('connection', socket => socket.on('message', raw => {
    const request = JSON.parse(raw.toString())
    if (request.kind) { socket.send('{}'); return }
    let result: unknown
    if (request.method === 'bot.roster') result = { agents: [{ agentId: 'bot-1', name: 'fixture' }] }
    else if (request.method === 'bot.transcript.offbox') result = { entries: [{ seq: 1, entryId: 'attachment-1', entryKind: 'user-attachment', body: Buffer.from(JSON.stringify({ file_path: '/remote/file', file_name: 'image.png' })).toString('base64') }] }
    else {
      if (failChunks) { socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { message: 'fixture failure' } })); return }
      const { offset, length } = request.params.args
      result = { totalSize: data.length, bytesBase64: data.subarray(offset, offset + length).toString('base64') }
    }
    socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
  }))
  try {
    const service = new ExportService(f.root, { owner: ['demo'] }, {
      bot: { kind: 'grok-bot', project: 'demo', account: 'fixture-account', cookieEnv: envName },
    }, { bot: (cookie, signal) => {
      const rpc = new GrokBotRpc(cookie, (_url, options) => new WebSocket(`ws://127.0.0.1:${address.port}`, options), 1000, signal)
      return { rpc, reader: new GrokBotReader(rpc) }
    } })
    const exported = await service.exportPage('owner', 'demo', 'bot')
    assert.equal(exported.errors.length, 0)
    assert.equal(exported.attachments.downloaded, 1)
    const message = service.read('owner', 'demo', 'bot', 'bot-1').messages[0]
    assert.equal(message.attachments?.[0].fileName, 'image.png')
    const project = join(f.root, readdirSync(f.root)[0]); const source = join(project, readdirSync(project)[0])
    assert.deepEqual(readFileSync(join(source, message.attachments![0].path)), data)
    assert.doesNotMatch(readFileSync(join(source, 'archive.json'), 'utf8'), /sso=fixture/)
    const onlyText = await service.exportPage('owner', 'demo', 'bot', 5, undefined, true)
    assert.equal(onlyText.attachments.downloaded, 0)
    assert.deepEqual(service.read('owner', 'demo', 'bot', 'bot-1').messages[0].attachments, message.attachments)
    failChunks = true
    const failed = await service.exportPage('owner', 'demo', 'bot')
    assert.equal(failed.attachments.failed, 1)
    assert.deepEqual(service.read('owner', 'demo', 'bot', 'bot-1').messages[0].attachments, message.attachments)
    const md = readdirSync(source).find(name => /^[a-f0-9]{64}\.md$/.test(name))!
    assert.ok(readFileSync(join(source, md), 'utf8').includes(message.attachments![0].path))
  } finally {
    for (const client of server.clients) client.terminate()
    await new Promise<void>(resolve => server.close(() => resolve())); f.close()
  }
})

test('attachment transfer can make forward progress beyond the history lookup deadline', { timeout: 5000 }, async () => {
  const f = fixture()
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await once(server, 'listening')
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('fixture address')
  const data = Buffer.from('abc')
  const timers = new Set<ReturnType<typeof setTimeout>>()
  server.on('connection', socket => socket.on('message', raw => {
    const req = JSON.parse(raw.toString())
    if (req.kind) { socket.send('{}'); return }
    let result
    if (req.method === 'bot.roster') result = { agents: [{ agentId: 'slow-bot' }] }
    else if (req.method === 'bot.transcript.offbox') result = { entries: [{ seq: 1, entryId: 'a', entryKind: 'user-attachment', body: Buffer.from(JSON.stringify({ file_path: '/file' })).toString('base64') }] }
    else {
      const { offset, length } = req.params.args
      result = { totalSize: data.length, bytesBase64: data.subarray(offset, offset + length).toString('base64') }
    }
    const reply = () => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, result })) }
    if (req.method === 'bot.command') { const timer = setTimeout(() => { timers.delete(timer); reply() }, 80); timers.add(timer) }
    else reply()
  }))
  try {
    const service = new ExportService(f.root, { owner: ['demo'] }, { bot: { project: 'demo', kind: 'grok-bot', account: 'fixture', cookieEnv: envName } }, {
      historyTimeoutMs: 50,
      bot: (cookie, signal) => { const rpc = new GrokBotRpc(cookie, (_url, options) => new WebSocket(`ws://127.0.0.1:${address.port}`, options), 1000, signal); return { rpc, reader: new GrokBotReader(rpc) } },
    })
    const result = await service.exportPage('owner', 'demo', 'bot')
    assert.deepEqual(result.errors, [])
    assert.equal(result.attachments.downloaded, 1)
  } finally {
    for (const timer of timers) clearTimeout(timer)
    for (const client of server.clients) client.terminate()
    await new Promise<void>(resolve => server.close(() => resolve())); f.close()
  }
})

test('caller cancellation preserves a durable attachment checkpoint and a later export resumes it', { timeout: 5000 }, async () => {
  const f = fixture()
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await once(server, 'listening')
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('fixture address')
  const controller = new AbortController()
  const data = Buffer.from('abcdefgh')
  let interrupt = true
  server.on('connection', socket => socket.on('message', raw => {
    const req = JSON.parse(raw.toString())
    if (req.kind) { socket.send('{}'); return }
    let result
    if (req.method === 'bot.roster') result = { agents: [{ agentId: 'resume-bot' }] }
    else if (req.method === 'bot.transcript.offbox') result = { entries: [{ seq: 1, entryId: 'a', entryKind: 'user-attachment', body: Buffer.from(JSON.stringify({ file_path: '/file' })).toString('base64') }] }
    else {
      const { offset, length } = req.params.args
      if (interrupt && offset === 4) { interrupt = false; controller.abort(); return }
      result = { totalSize: data.length, bytesBase64: data.subarray(offset, Math.min(offset + length, offset + 4)).toString('base64') }
    }
    socket.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }))
  }))
  try {
    const service = new ExportService(f.root, { owner: ['demo'] }, { bot: { project: 'demo', kind: 'grok-bot', account: 'fixture', cookieEnv: envName } }, {
      bot: (cookie, signal) => { const rpc = new GrokBotRpc(cookie, (_url, options) => new WebSocket(`ws://127.0.0.1:${address.port}`, options), 1000, signal); return { rpc, reader: new GrokBotReader(rpc) } },
    })
    const stopped = await service.exportPage('owner', 'demo', 'bot', 5, undefined, false, controller.signal)
    assert.equal(stopped.attachments.failed, 1)
    const project = join(f.root, readdirSync(f.root)[0]); const source = join(project, readdirSync(project)[0])
    assert.ok(readdirSync(join(source, 'attachments')).some(name => name.endsWith('.partial')))
    const resumed = await service.exportPage('owner', 'demo', 'bot')
    assert.equal(resumed.attachments.downloaded, 1)
    const attachment = service.read('owner', 'demo', 'bot', 'resume-bot').messages[0].attachments![0]
    assert.deepEqual(readFileSync(join(source, attachment.path)), data)
  } finally {
    for (const client of server.clients) client.terminate()
    await new Promise<void>(resolve => server.close(() => resolve())); f.close()
  }
})
