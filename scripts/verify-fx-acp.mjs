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

const [fx] = process.argv.slice(2)
assert.ok(fx && isAbsolute(fx), 'Usage: node scripts/verify-fx-acp.mjs <absolute-fx-bin>')
const run = promisify(execFile)
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const home = mkdtempSync(join(tmpdir(), 'bridge-fx-acp-'))
const config = join(home, 'bridge.json')
const database = join(home, 'bridge.sqlite')
const grants = { peer: ['smoke'], 'fx-sender': ['smoke'], 'fx-receiver': ['smoke'] }
const observations = []
let requestId
const server = createServer(async (req, res) => {
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const { messages, tools } = JSON.parse(Buffer.concat(chunks).toString())
  const receiving = messages.some(m => m.role === 'user' && String(m.content).includes('RECEIVE_FIXTURE'))
  const output = messages.findLast(m => m.role === 'tool')
  const toolbox = tools?.find(t => t.function?.name === 'toolbox')
  const action = receiving
    ? { run: 'mcp_bridge_reply', arguments: { id: requestId, body: 'FX_REPLY', key: 'reply' } }
    : { run: 'mcp_bridge_send_message', arguments: { project: 'smoke', recipient: 'fx-receiver', body: 'FX_REQUEST', key: 'send' } }
  if (output) observations.push(String(output.content))
  const message = toolbox && !output
    ? { role: 'assistant', tool_calls: [{ index: 0, id: 'fixture_call', type: 'function',
      function: { name: 'toolbox', arguments: JSON.stringify(action) } }] }
    : { role: 'assistant', content: 'FX_WORKER_OK' }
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
  const commands = Object.fromEntries(['fx-sender', 'fx-receiver'].map(principal => [principal, {
    command: fx, cwd: home, args: ['acp'], promptMode: 'acp', timeoutMs: 30_000,
    inheritEnv: ['HOME', 'FX_HOME', 'PATH', 'NO_PROXY'],
    acpMcpServers: [{ name: 'bridge', command: process.execPath, args: [cli, 'mcp', config, principal] }],
  }]))
  mkdirSync(join(home, '.fx'))
  writeFileSync(join(home, '.fx/settings.json'), JSON.stringify({
    provider: 'fixture', models: { fixture: 'fixture' },
    providers: { fixture: { protocol: 'openai-chat-completions',
      base_url: 'http://127.0.0.1:' + server.address().port + '/v1', auth: { type: 'none' }, tool_choice_mode: 'send' } },
    permission: { mcp_bridge_send_message: 'allow', mcp_bridge_reply: 'allow' },
  }))
  writeFileSync(config, JSON.stringify({ database, grants, commands }))
  bridge = new Bridge(database, grants, Object.keys(commands))
  const execute = async (target, prompt) => {
    const task = bridge.delegate('peer', 'smoke', target, prompt, target)
    await run(process.execPath, [cli, 'worker', config, '--once'], {
      env: { HOME: home, FX_HOME: join(home, '.fx'), PATH: process.env.PATH, NO_PROXY: '127.0.0.1,localhost' },
      timeout: 33_000,
    })
    const finished = bridge.taskStatus('peer', task.id)
    assert.equal(finished.status, 'succeeded', finished.result)
    assert.equal(finished.result, 'FX_WORKER_OK')
  }
  await execute('fx-sender', 'SEND_FIXTURE')
  const [request] = bridge.inbox('fx-receiver', 'smoke')
  assert.equal(request?.sender, 'fx-sender')
  assert.equal(request.body, 'FX_REQUEST')
  requestId = request.id
  await execute('fx-receiver', 'RECEIVE_FIXTURE')
  const replies = bridge.inbox('fx-sender', 'smoke')
  assert.equal(replies.length, 1)
  const [reply] = replies
  assert.equal(reply.sender, 'fx-receiver')
  assert.equal(reply.body, 'FX_REPLY')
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
