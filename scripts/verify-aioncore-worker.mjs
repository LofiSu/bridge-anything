import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../dist/core/bridge.js'
import { join } from 'node:path'
const base = new URL(process.argv[2])
if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.href !== base.origin + '/') {
  throw new Error('Pass a temporary local AionCore HTTP origin')
}
const marker = randomUUID()
const callId = 'bridge_fixture'
const toolArguments = JSON.stringify({ project: 'smoke', recipient: 'peer', body: marker, key: marker })
let toolPhase = false
let receipt
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  if (req.url.endsWith('/models')) return res.end(JSON.stringify({data:[{id:'fixture'}]}))
  if (!req.url.endsWith('/chat/completions')) return res.writeHead(404).end()
  const input = JSON.parse(body)
  assert.equal(input.stream, true)
  const tool = input.tools?.find(tool => tool.function?.name === 'send_message')
  const result = input.messages.findLast(message => message.role === 'tool' && message.tool_call_id === callId)
  if (result) receipt = JSON.stringify(result.content)
  const delta = toolPhase && tool && !result
    ? { role: 'assistant', tool_calls: [{
        index: 0, id: callId, type: 'function', function: {
          name: tool.function.name,
          arguments: toolArguments,
        },
      }] }
    : { role: 'assistant', content: marker }
  res.setHeader('content-type', 'text/event-stream')
  for (const choice of [
    { delta, finish_reason: null },
    { delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' },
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
async function waitFor(probe) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const value = await probe()
    if (value) return value
    await delay(250)
  }
  throw new Error('AionCore test event did not arrive')
}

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

  const connector = await api('/api/mcp/servers', {
    name: 'bridge-' + marker,
    transport: { type: 'stdio', command: process.execPath, args: [cli, 'mcp', config, 'aionui'] },
  })
  await api('/api/mcp/servers/' + connector.id + '/toggle', {})
  toolPhase = true
  const chat = await api('/api/conversations', {
    type: 'aionrs', name: 'Bridge MCP fixture', extra: {},
    model: { provider_id: provider.id, model: 'fixture' },
  })
  const path = '/api/conversations/' + chat.id
  const accepted = await api(path + '/messages', { content: 'Send the fixture message using Bridge MCP.' })
  const confirmation = await waitFor(async () => {
    const confirmations = await api(path + '/confirmations')
    return confirmations.find(item => item.call_id === callId && item.command_type === 'mcp'
      && item.action === 'send_message'
      && item.description === `MCP bridge-${marker}/send_message: ${toolArguments}`)
  })
  const allow = confirmation.options.find(option => option.value === 'proceed_once')
  assert.ok(allow, 'AionCore did not offer a one-time allow decision')
  await api(path + '/confirmations/' + encodeURIComponent(confirmation.call_id) + '/confirm', {
    msg_id: accepted.msg_id, data: { value: allow.value }, always_allow: false,
  })
  await waitFor(async () => {
    const state = await api(path)
    return state.status === 'finished' && !state.runtime.is_processing
  })
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].sender, 'aionui')
  assert.equal(inbox[0].body, marker)
  assert.ok(receipt?.includes(inbox[0].id), 'The model did not receive the persisted message ID')
  console.log('PASS AionCore called Bridge MCP and returned the durable message ID to the model')
} finally {
  server.closeAllConnections()
  server.close()
  bridge.close()
  rmSync(directory, { recursive: true, force: true })
}
