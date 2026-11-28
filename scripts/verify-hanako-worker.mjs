import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [launcher, port] = process.argv.slice(2)
if (!launcher || !isAbsolute(launcher) || !/^\d+$/.test(port ?? '') || Number(port) < 1 || Number(port) > 65535) {
  throw new Error('Usage: node scripts/verify-hanako-worker.mjs <absolute hana-server executable> <unused loopback port>')
}
const base = new URL(`http://127.0.0.1:${port}`)
const directory = mkdtempSync(join(tmpdir(), 'bridge-hanako-worker-'))
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const token = randomUUID()
const marker = 'BRIDGE_HANAKO_' + randomUUID()
const prompt = 'Reply with exactly ' + marker
const inboxPrompt = 'Read the Bridge fixture inbox and report the result.'
const inboxMarker = randomUUID()
const replyPrompt = 'Reply to the Bridge fixture message.'
const replyMarker = randomUUID()
let sawPrompt = false
const toolResults = new Map()
const model = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const input = JSON.parse(Buffer.concat(chunks).toString())
  const messages = input.messages ?? []
  const isInboxTurn = messages.some(message =>
    message.role === 'user' && JSON.stringify(message.content).includes(inboxPrompt))
  const isReplyTurn = messages.some(message =>
    message.role === 'user' && JSON.stringify(message.content).includes(replyPrompt))
  const isWorkerTurn = messages.some(message =>
    message.role === 'user' && JSON.stringify(message.content).includes(prompt))
  sawPrompt ||= isWorkerTurn
  const toolName = isInboxTurn ? 'inbox_list' : isReplyTurn ? 'reply' : undefined
  const callId = 'call_' + toolName
  const tool = toolName && input.tools?.find(entry => entry.function?.name === 'mcp_bridge_' + toolName)
  const returned = messages.findLast(message => message.role === 'tool' && message.tool_call_id === callId)
  if (returned) toolResults.set(toolName, returned.content)
  const call = tool && !returned
  const content = isWorkerTurn || toolName ? marker : '{}'
  const args = isReplyTurn
    ? { id: JSON.parse(toolResults.get('inbox_list')).messages[0].id, body: replyMarker, key: 'hana-reply' }
    : { project: 'smoke' }
  const responseId = randomUUID()
  const response = call ? { role: 'assistant', tool_calls: [{
    index: 0, id: callId, type: 'function',
    function: { name: tool.function.name, arguments: JSON.stringify(args) },
  }] } : { role: 'assistant', content }
  res.setHeader('content-type', 'text/event-stream')
  for (const [delta, finish_reason] of [[response, null], [{}, call ? 'tool_calls' : 'stop']]) {
    const event = { id: responseId, object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta, finish_reason }] }
    res.write(`data: ${JSON.stringify(event)}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})
const request = (path, method = 'GET', body) => fetch(new URL(path, base), {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  redirect: 'error', signal: AbortSignal.timeout(3000),
})
const configure = async (path, body) => {
  const response = await request(path, 'PUT', body)
  assert.ok(response.ok, `HanaAgent could not configure the fixture at ${path}: HTTP ${response.status}`)
}

let hana
let exited
let bridge
try {
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  hana = spawn(launcher, [], {
    env: { PATH: process.env.PATH, HANA_HOME: join(directory, 'hana'), HANA_PORT: port, HANA_TOKEN: token },
    stdio: 'ignore',
  })
  await once(hana, 'spawn')
  exited = once(hana, 'exit')
  let ready = false
  for (let attempt = 0; attempt < 40 && hana.exitCode === null; attempt++) {
    const health = await request('/api/health').catch(() => undefined)
    if (health?.ok) {
      ready = true
      break
    }
    await delay(250)
  }
  assert.ok(ready, 'isolated HanaAgent server did not become ready')
  await configure('/api/config', { providers: { bridgefixture: {
    display_name: 'Bridge Fixture', base_url: `http://127.0.0.1:${model.address().port}/v1`,
    api: 'openai-completions', api_key: 'fixture',
    models: [{ id: 'fixture', context: 128000, maxOutput: 4096, image: false, reasoning: false }],
  } } })
  await configure('/api/agents/hanako/config', { models: { chat: { id: 'fixture', provider: 'bridgefixture' } } })

  const database = join(directory, 'bridge.sqlite')
  const config = join(directory, 'bridge.json')
  const grants = { hanako: ['smoke'], peer: ['smoke'] }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { hanako: {
    command: process.execPath, args: [join(dist, 'adapters/hanako-worker.js')], cwd: directory,
    timeoutMs: 40_000, inheritEnv: ['HANA_API_URL', 'HANA_TOKEN'],
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['hanako'])
  const inbound = bridge.send('peer', 'smoke', 'hanako', inboxMarker, 'hana-inbox')
  await configure('/api/mcp/settings/enabled', { enabled: true })
  await configure('/api/mcp/settings/defer', { deferEnabled: false })
  const registrationResponse = await request('/api/mcp/connectors', 'POST', {
    id: 'bridge', name: 'Bridge', transport: 'stdio', enabled: true,
    command: process.execPath, args: [join(dist, 'cli.js'), 'mcp', config, 'hanako'],
    permissionMode: 'allowlist', trustReadOnlyHint: true, pinnedTools: { inbox_list: true, reply: true }, toolPermissions: { reply: 'allow' },
  })
  assert.ok(registrationResponse.ok, 'HanaAgent could not register the native Bridge connector')
  const registration = await registrationResponse.json()
  await configure('/api/agents/hanako/config', {
    mcp: { connectors: { bridge: { enabled: true, tools: { inbox_list: true, reply: true } } } },
  })
  const refresh = await request(`/api/mcp/connectors/${registration.connector.id}/refresh-tools`, 'POST', {})
  assert.ok(refresh.ok, 'HanaAgent did not discover the native Bridge tools')
  const runWorker = async () => promisify(execFile)(process.execPath, [join(dist, 'cli.js'), 'worker', config, '--once'], {
    env: { HANA_API_URL: base.origin, HANA_TOKEN: token }, timeout: 45_000,
  })
  const task = bridge.delegate('peer', 'smoke', 'hanako', prompt, 'hanako-worker')
  await runWorker()
  const result = bridge.taskStatus('peer', task.id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.equal(result.result.trim(), marker)
  assert.ok(sawPrompt, 'fixture did not receive the delegated prompt')
  async function runMcpTurn(text, permissionMode) {
    const sessionResponse = await request('/api/sessions/new-detached', 'POST', {
      memoryEnabled: false, permissionMode, cwd: directory,
    })
    assert.ok(sessionResponse.ok)
    const session = await sessionResponse.json()
    assert.equal(session.permissionMode, permissionMode)
    assert.ok(session.sessionId && session.path)
    const socketUrl = new URL('/ws', base)
    socketUrl.protocol = 'ws:'
    socketUrl.searchParams.set('token', token)
    const socket = new WebSocket(socketUrl)
    let timer
    try {
      await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('HanaAgent MCP turn timed out')), 20_000)
        socket.addEventListener('open', () => socket.send(JSON.stringify({
          type: 'prompt', text, sessionId: session.sessionId, sessionPath: session.path,
        })))
        socket.addEventListener('message', event => {
          const message = JSON.parse(String(event.data))
          if (message.sessionId !== session.sessionId) return
          if (message.type === 'error') reject(new Error('HanaAgent MCP turn failed'))
          if (message.type === 'turn_end') resolve()
        })
        socket.addEventListener('error', () => reject(new Error('HanaAgent MCP turn socket failed')))
      })
    } finally {
      clearTimeout(timer)
      socket.close()
    }
  }
  async function readToolResult(name) {
    for (let attempt = 0; !toolResults.has(name) && attempt < 40; attempt++) await delay(100)
    assert.equal(typeof toolResults.get(name), 'string', `HanaAgent did not return ${name} to the model`)
    return JSON.parse(toolResults.get(name))
  }

  await runMcpTurn(inboxPrompt, 'read_only')
  assert.deepEqual(await readToolResult('inbox_list'), { messages: [inbound], nextCursor: null })
  await runMcpTurn(replyPrompt, 'ask')
  const reply = await readToolResult('reply')
  assert.equal(reply.body, replyMarker)
  assert.equal(reply.sender, 'hanako')
  assert.equal(reply.conversation, inbound.conversation)
  assert.deepEqual(bridge.inbox('peer', 'smoke'), [reply])
  assert.deepEqual(bridge.inbox('hanako', 'smoke'), [inbound])
  console.log('PASS HanaAgent Worker and model-driven MCP read and threaded reply')
} finally {
  if (exited && hana.exitCode === null && hana.signalCode === null) {
    hana.kill('SIGTERM')
    if (!await Promise.race([exited.then(() => true), delay(2000, false, { ref: false })])) {
      hana.kill('SIGKILL')
      await exited
    }
  }
  model.close()
  model.closeAllConnections()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
