import { createHmac } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Bridge } from '../src/core/bridge.ts'
import { createOAuthResource } from '../src/mcp/oauth.ts'
import { startHttp } from '../src/mcp/http.ts'

test('HTTP MCP authenticates every request and derives mailbox identity from its token', async () => {
  const bridge = new Bridge(':memory:', { alice: ['demo'], bob: ['demo'], eve: ['other'], hook: ['demo'] })
  const credentials = new Map([['alice-secret', 'alice'], ['bob-secret', 'bob'], ['eve-secret', 'eve'], ['hook-secret', 'hook']])
  const http = await startHttp(bridge, credentials, 0, new Map([
    ['build', { sender: 'hook', project: 'demo', target: 'bob', secret: 'fixture' }],
  ]))
  const endpoint = new URL(`http://127.0.0.1:${http.port}/mcp`)
  const names = ['alice', 'bob', 'eve', 'hook']
  const clients = names.map(name => new Client({ name, version: '1' }))
  try {
    assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401)
    assert.equal((await fetch(endpoint, { method: 'POST', headers: {
      Authorization: 'Bearer alice-secret', Origin: 'https://untrusted.example',
    } })).status, 403)
    await Promise.all(clients.map((client, index) => client.connect(new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: `Bearer ${names[index]}-secret` } },
    }))))
    const [alice, bob, eve, hook] = clients
    const sent = await alice.callTool({ name: 'send_message', arguments: {
      project: 'demo', recipient: 'bob', body: 'Hello', key: 'request',
    } })
    assert.equal(CallToolResultSchema.parse(sent).structuredContent?.sender, 'alice')
    const inbox = await bob.callTool({ name: 'inbox_list', arguments: { project: 'demo' } })
    assert.deepEqual(inbox.structuredContent, { messages: [sent.structuredContent], nextCursor: null })
    assert.equal((await eve.callTool({ name: 'inbox_list', arguments: { project: 'demo' } })).isError, true)
    const body = JSON.stringify({ body: 'Build complete' })
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = createHmac('sha256', 'fixture').update(`${timestamp}.build-1.${body}`).digest('hex')
    const deliver = () => fetch(new URL('/webhooks/build', endpoint), { method: 'POST', body, headers: {
      'x-bridge-delivery': 'build-1', 'x-bridge-timestamp': timestamp, 'x-bridge-signature': signature,
    } })
    const first = await deliver()
    const repeated = await deliver()
    assert.equal(first.status, 202)
    assert.equal(repeated.status, 202)
    const accepted = await first.json()
    assert.deepEqual(await repeated.json(), accepted)
    const afterWebhook = await bob.callTool({ name: 'inbox_list', arguments: { project: 'demo' } })
    const messages = CallToolResultSchema.parse(afterWebhook).structuredContent?.messages as { id: string; sender: string; conversation: string }[]
    const deliveries = messages.filter(message => message.id === accepted.id && message.sender === 'hook')
    assert.equal(deliveries.length, 1)

    const reply = await bob.callTool({ name: 'reply', arguments: {
      id: accepted.id, body: 'Build acknowledged', key: 'build-reply',
    } })
    const out = CallToolResultSchema.parse(reply).structuredContent
    assert.equal(out?.sender, 'bob')
    assert.equal(out?.recipient, 'hook')
    assert.equal(out?.conversation, deliveries[0].conversation)
    assert.equal(out?.body, 'Build acknowledged')
    const hookInbox = await hook.callTool({ name: 'inbox_list', arguments: { project: 'demo' } })
    assert.deepEqual(hookInbox.structuredContent, { messages: [out], nextCursor: null })

  } finally {
    await Promise.allSettled(clients.map(client => client.close()))
    await http.close()
    bridge.close()
  }
})


test('HTTP publishes OAuth metadata and uses an introspected principal', async () => {
  const bridge = new Bridge(':memory:', { alice: ['demo'], bob: ['demo'] })
  const oauth = createOAuthResource({
    issuer: 'https://id.example', resource: 'https://bridge.example/mcp',
    introspectionUrl: 'https://id.example/introspect', clientId: 'bridge', clientSecret: 'fixture',
    principalBySubject: new Map([['subject', 'alice']]),
  }, async (_url, init) => Response.json({
    active: new URLSearchParams(String(init?.body)).get('token') === 'valid-oauth',
    iss: 'https://id.example', aud: 'https://bridge.example/mcp',
    sub: 'subject', exp: Math.floor(Date.now() / 1000) + 30, scope: 'bridge:access',
  }))
  const http = await startHttp(bridge, new Map(), 0, new Map(), oauth)
  const endpoint = new URL(`http://127.0.0.1:${http.port}/mcp`)
  const client = new Client({ name: 'oauth-test', version: '1' })
  try {
    const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: 'Bearer invalid' } })
    assert.equal(response.status, 401)
    assert.match(response.headers.get('www-authenticate') ?? '', /resource_metadata=/)
    const metadata = await fetch(new URL(oauth.metadataPath, endpoint))
    assert.deepEqual(await metadata.json(), oauth.metadata)
    await client.connect(new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: 'Bearer valid-oauth' } },
    }))
    const sent = await client.callTool({ name: 'send_message', arguments: {
      project: 'demo', recipient: 'bob', body: 'OAuth fixture', key: 'oauth',
    } })
    assert.equal(CallToolResultSchema.parse(sent).structuredContent?.sender, 'alice')
  } finally {
    await client.close()
    await http.close()
    bridge.close()
  }
})


test('HTTP webhook retries and MCP replies retain their IDs after restarting Bridge', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-webhook-http-'))
  const database = join(directory, 'bridge.sqlite')
  const grants = { hook: ['demo'], agent: ['demo'] }
  const tokens = new Map([['agent-token', 'agent'], ['hook-token', 'hook']])
  const routes = new Map([['build', { sender: 'hook', project: 'demo', target: 'agent', secret: 'fixture' }]])
  const payload = 'Build complete'
  let original: { id: string } | undefined
  let reply: Record<string, unknown> | undefined

  try {
    for (const identity of ['agent', 'hook']) {
      const bridge = new Bridge(database, grants)
      const client = new Client({ name: identity, version: '1' })
      let server: Awaited<ReturnType<typeof startHttp>> | undefined
      try {
        server = await startHttp(bridge, tokens, 0, routes)
        const origin = `http://127.0.0.1:${server.port}`
        const deliver = (body: string) => {
          const bytes = JSON.stringify({ body })
          const timestamp = String(Math.floor(Date.now() / 1000))
          return fetch(origin + '/webhooks/build', { method: 'POST', body: bytes, headers: {
            'x-bridge-delivery': 'restart',
            'x-bridge-timestamp': timestamp,
            'x-bridge-signature': createHmac('sha256', 'fixture').update(`${timestamp}.restart.${bytes}`).digest('hex'),
          } })
        }
        const delivery = await deliver(payload)
        assert.equal(delivery.status, 202)
        const accepted = await delivery.json() as { id: string }
        await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', origin), {
          requestInit: { headers: { Authorization: `Bearer ${identity}-token` } },
        }))
        const inbox = await client.callTool({ name: 'inbox_list', arguments: { project: 'demo' } })
        if (identity === 'agent') {
          original = accepted
          const messages = CallToolResultSchema.parse(inbox).structuredContent?.messages as { id: string; sender: string; conversation: string }[]
          assert.equal(messages.length, 1)
          assert.equal(messages[0].sender, 'hook')
          assert.equal(messages[0].id, original.id)
          const result = await client.callTool({ name: 'reply', arguments: {
            id: original.id, body: 'Build acknowledged', key: 'restart-reply',
          } })
          reply = CallToolResultSchema.parse(result).structuredContent
          assert.equal(reply?.conversation, messages[0].conversation)
        } else {
          assert.deepEqual(accepted, original)
          assert.equal((await deliver('Conflicting content')).status, 409)
          assert.deepEqual(inbox.structuredContent, { messages: [reply], nextCursor: null })
          assert.equal(bridge.inbox('agent', 'demo').length, 1)
        }
      } finally {
        try { await client.close() } finally {
          try { await server?.close() } finally { bridge.close() }
        }
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
