import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const [manifest, projectPath, providerId, modelId, extra] = process.argv.slice(2)
if (!manifest || !isAbsolute(manifest) || !projectPath || !isAbsolute(projectPath) || extra !== undefined
  || ((providerId !== undefined || modelId !== undefined) && (!providerId?.trim() || !modelId?.trim()))) {
  throw new Error('Usage: node scripts/verify-pi-desktop-control.mjs <absolute manifest> <absolute test project> [provider ID] [model ID]')
}
const connection = JSON.parse(readFileSync(manifest, 'utf8'))
const url = new URL(connection.url)
assert.ok(connection.active && connection.protocol === 'streamable-http' && connection.token)
assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/mcp'
  && !url.username && !url.password && !url.search && !url.hash)
const transport = new StreamableHTTPClientTransport(url, {
  requestInit: { headers: { Authorization: 'Bearer ' + connection.token }, redirect: 'error' },
  fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
})
const client = new Client({ name: 'bridge-native-smoke', version: '1' })
const options = { timeout: 5000 }
const call = async (name, args) => {
  const result = await client.callTool({ name, arguments: args }, undefined, options)
  assert.ok(!result.isError, 'PI-Desktop rejected ' + name)
  return result.structuredContent
}
try {
  await client.connect(transport, options)
  const { tools } = await client.listTools(undefined, options)
  for (const name of ['pi_session_create', 'pi_agent_prompt', 'pi_agent_status', 'pi_session_get', 'pi_agent_abort']) {
    assert.ok(tools.some(tool => tool.name === name), 'Missing ' + name)
  }
  const selection = providerId && modelId ? { providerId, modelId } : {}
  const { session } = await call('pi_session_create', { title: 'Bridge smoke', projectPath, ...selection })
  assert.ok(session.id)
  const { status } = await call('pi_agent_status', { sessionId: session.id })
  assert.equal(status.sessionId, session.id)
  assert.equal(status.isRunning, false)
  assert.equal(status.pendingToolConfirmations, 0)
  const history = await call('pi_session_get', { id: session.id, messageLimit: 20 })
  assert.equal(history.session.id, session.id)
  assert.deepEqual(history.session.messages, [])
  if (providerId && modelId) {
    assert.equal(history.session.providerId, providerId)
    assert.equal(history.session.modelId, modelId)
  }
  console.log('PASS native PI-Desktop MCP tool discovery, session creation, status, and transcript read')
} finally {
  await transport.terminateSession().catch(() => {})
  await client.close()
}
