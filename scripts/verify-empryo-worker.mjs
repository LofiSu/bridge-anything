import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [binary] = process.argv.slice(2)
assert.ok(binary && isAbsolute(binary), 'Pass the absolute path to the Empryo CLI')
const run = promisify(execFile)
const dir = mkdtempSync(join(tmpdir(), 'bridge-empryo-'))
const project = join(dir, 'project')
const config = join(dir, 'bridge.json')
const database = join(dir, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { empryo: ['smoke'], peer: ['smoke'] }
const prompt = 'Headless stdin fixture ' + randomUUID()
const answer = 'empryo-bridge-' + randomUUID()
let observed = false
const inboxBody = 'peer-inbox-' + randomUUID()
const steps = ['inbox_list', 'reply', 'send_message']
let nextStep = 0
const toolNames = new Set()
const receipts = new Map()
const model = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    return response.writeHead(404).end()
  }
  let body = ''
  for await (const chunk of request) body += chunk
  observed ||= body.includes(prompt)
  const payload = JSON.parse(body)
  for (const entry of payload.messages) {
    if (entry.role !== 'tool') continue
    const blocks = typeof entry.content === 'string' ? JSON.parse(entry.content) : entry.content
    const result = Array.isArray(blocks)
      ? blocks.filter(part => part.type === 'text').map(part => part.text).join('')
      : JSON.stringify(blocks)
    receipts.set(entry.tool_call_id, result)
  }
  for (const entry of payload.tools ?? []) if (entry.function?.name) toolNames.add(entry.function.name)
  const step = steps[nextStep]
  const name = 'mcp__bridge__' + step
  const available = payload.tools?.some(entry => entry.function?.name === name)
  const inbox = receipts.get('call_inbox_list')
  const inboxId = inbox && JSON.parse(inbox).messages?.find(message => message.body === inboxBody)?.id
  const args = {
    inbox_list: { project: 'smoke' },
    reply: inboxId ? { id: inboxId, body: answer, key: 'fixture-reply' } : null,
    send_message: receipts.has('call_reply')
      ? { project: 'smoke', recipient: 'peer', body: answer, key: 'fixture-send' } : null,
  }[step]
  const call = available && args
  if (call) nextStep++
  const message = call ? { role: 'assistant', content: null, tool_calls: [{
    id: 'call_' + step, type: 'function', function: { name, arguments: JSON.stringify(args) },
  }] } : { role: 'assistant', content: answer }
  const finishReason = call ? 'tool_calls' : 'stop'
  const base = { id: 'fixture', created: 1, model: 'test-model' }
  if (!payload.stream) {
    return response.setHeader('content-type', 'application/json').end(JSON.stringify({
      ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finishReason }],
      usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
    }))
  }
  response.setHeader('content-type', 'text/event-stream')
  const streamingMessage = call ? { ...message, tool_calls: [{ ...message.tool_calls[0], index: 0 }] } : message
  for (const [delta, finish_reason] of [[streamingMessage, null], [{}, finishReason]]) {
    response.write('data: ' + JSON.stringify({
      ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
  }
  response.end('data: [DONE]\n\n')
})

let bridge
try {
  mkdirSync(join(dir, '.empryo'))
  mkdirSync(project)
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  writeFileSync(join(dir, '.empryo', 'config.json'), JSON.stringify({
    providers: [{ id: 'fixture', baseURL: 'http://127.0.0.1:' + model.address().port + '/v1',
      models: ['test-model'], modelsAPI: false, api: 'chat' }],
    defaultModel: 'fixture/test-model',
    agentFeatures: { toolLoading: 'all' },
    mcpServers: [{ name: 'bridge', command: process.execPath, args: [cli, 'mcp', config, 'empryo'] }],
  }))
  const env = { HOME: dir, PATH: process.env.PATH, EMPRYO_NO_GENOME: '1' }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { empryo: {
    command: binary, preset: 'empryo', cwd: project, timeoutMs: 40_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['empryo'])
  const incoming = bridge.send('peer', 'smoke', 'empryo', inboxBody, 'fixture-inbox')
  const { id } = bridge.delegate('peer', 'smoke', 'empryo', prompt, 'native')
  await run(process.execPath, [cli, 'worker', config, '--once'], { cwd: project, env, timeout: 45_000 })
  bridge.close()
  bridge = new Bridge(database, grants, ['empryo'])
  const result = bridge.taskStatus('peer', id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.ok(observed, 'The loopback model did not receive the delegated prompt')
  assert.equal(result.result?.trim(), answer)
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 2, JSON.stringify({ nextStep, receipts: [...receipts], tools: [...toolNames] }))
  for (const message of inbox) {
    assert.equal(message.sender, 'empryo')
    assert.equal(message.body, answer)
  }
  const reply = inbox.find(message => message.conversation === incoming.conversation)
  const send = inbox.find(message => message.conversation !== incoming.conversation)
  assert.ok(reply && send, 'Reply must preserve the incoming conversation ID')
  assert.ok(receipts.get('call_inbox_list')?.includes(incoming.id))
  assert.ok(receipts.get('call_reply')?.includes(reply.id))
  assert.ok(receipts.get('call_send_message')?.includes(send.id))
  console.log('PASS Empryo Worker persisted its answer and native inbox, reply, and send receipts matched')
} finally {
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
