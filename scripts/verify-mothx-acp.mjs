import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../src/core/bridge.ts'

const [mothx] = process.argv.slice(2)
assert.ok(mothx && isAbsolute(mothx), 'Usage: node scripts/verify-mothx-acp.mjs <absolute-mothx-bin>')
const run = promisify(execFile)
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const home = mkdtempSync(join(tmpdir(), 'bridge-mothx-acp-'))
const config = join(home, 'bridge.json')
const database = join(home, 'bridge.sqlite')
const grants = { peer: ['smoke'], 'mothx-sender': ['smoke'], 'mothx-receiver': ['smoke'] }
const observations = []
let requestId
const server = createServer(async (req, res) => {
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const { messages, tools } = JSON.parse(Buffer.concat(chunks).toString())
  const receiving = messages.some(m => m.role === 'user' && String(m.content).includes('RECEIVE_FIXTURE'))
  const output = messages.findLast(m => m.role === 'tool')
  const tool = tools?.find(t => t.function?.name?.endsWith(receiving ? 'reply' : 'send_message'))
  const action = receiving
    ? { arguments: { id: requestId, body: 'MOTHX_REPLY', key: 'reply' } }
    : { arguments: { project: 'smoke', recipient: 'mothx-receiver', body: 'MOTHX_REQUEST', key: 'send' } }
  if (output) observations.push(String(output.content))
  const message = tool && !output
    ? { role: 'assistant', tool_calls: [{ index: 0, id: 'fixture_call', type: 'function',
      function: { name: tool.function.name, arguments: JSON.stringify(action.arguments) } }] }
    : { role: 'assistant', content: 'MOTHX_WORKER_OK' }
  res.setHeader('content-type', 'text/event-stream')
  for (const [delta, finish_reason] of [[message, null], [{}, message.tool_calls ? 'tool_calls' : 'stop']]) {
    res.write('data: ' + JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
})

let bridge
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const commands = Object.fromEntries(['mothx-sender', 'mothx-receiver'].map(principal => [principal, {
    command: mothx, cwd: home, args: ['acp', '--mode', 'agent'], promptMode: 'acp', timeoutMs: 30_000,
    inheritEnv: ['HOME', 'MOTHX_DIR', 'PATH', 'NO_PROXY'],
    acpMcpServers: [{ name: 'bridge', command: process.execPath, args: [cli, 'mcp', config, principal] }],
  }]))
  mkdirSync(join(home, '.mothx'))
  writeFileSync(join(home, '.mothx/settings.json'), JSON.stringify({
    defaultProvider: 'fixture', defaultModel: 'fixture', updateCheck: false,
    providers: { fixture: { api: 'openai-chat', apiKey: 'fixture',
      baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
      models: [{ id: 'fixture', name: 'fixture', contextWindow: 32000, maxTokens: 4096 }] } },
  }))
  writeFileSync(config, JSON.stringify({ database, grants, commands }))
  bridge = new Bridge(database, grants, Object.keys(commands))
  const execute = async (target, prompt) => {
    const task = bridge.delegate('peer', 'smoke', target, prompt, target)
    await run(process.execPath, [cli, 'worker', config, '--once'], {
      env: { HOME: home, MOTHX_DIR: join(home, '.mothx'), PATH: process.env.PATH, NO_PROXY: '127.0.0.1,localhost' },
      timeout: 33_000,
    })
    const finished = bridge.taskStatus('peer', task.id)
    assert.equal(finished.status, 'succeeded', finished.result)
    assert.equal(finished.result, 'MOTHX_WORKER_OK')
  }
  await execute('mothx-sender', 'SEND_FIXTURE')
  const [request] = bridge.inbox('mothx-receiver', 'smoke')
  assert.equal(request?.sender, 'mothx-sender')
  assert.equal(request.body, 'MOTHX_REQUEST')
  requestId = request.id
  await execute('mothx-receiver', 'RECEIVE_FIXTURE')
  const replies = bridge.inbox('mothx-sender', 'smoke')
  assert.equal(replies.length, 1)
  const [reply] = replies
  assert.equal(reply.sender, 'mothx-receiver')
  assert.equal(reply.body, 'MOTHX_REPLY')
  assert.equal(reply.conversation, request.conversation)
  assert.equal(observations.length, 2)
  assert.ok(observations[0].includes(request.id))
  assert.ok(observations[1].includes(reply.id))
  console.log(JSON.stringify({ request: request.id, reply: reply.id, conversation: reply.conversation }))
} finally {
  bridge?.close()
  server.close()
  rmSync(home, { recursive: true, force: true })
}
