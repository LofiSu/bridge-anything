import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../src/core/bridge.ts'

const [morph] = process.argv.slice(2)
assert.ok(morph && isAbsolute(morph), 'Usage: node scripts/verify-morph-worker.mjs <absolute-morph-bin>')
const run = promisify(execFile)
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const home = mkdtempSync(join(tmpdir(), 'bridge-morph-acp-'))
const config = join(home, 'bridge.json')
const database = join(home, 'bridge.sqlite')
const launcher = join(home, 'capture-stderr.sh')
const diagnostics = join(home, 'morph-stderr')
writeFileSync(launcher, '#!/bin/sh\nlog=$1\nshift\nexec "$@" 2>"$log"\n', { mode: 0o700 })
const grants = { peer: ['smoke'], 'morph-sender': ['smoke'], 'morph-receiver': ['smoke'] }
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
    ? { arguments: { id: requestId, body: 'MORPH_REPLY', key: 'reply' } }
    : { arguments: { project: 'smoke', recipient: 'morph-receiver', body: 'MORPH_REQUEST', key: 'send' } }
  if (output) observations.push(String(output.content))
  const message = tool && !output
    ? { role: 'assistant', tool_calls: [{ index: 0, id: 'fixture_call', type: 'function',
      function: { name: tool.function.name, arguments: JSON.stringify(action.arguments) } }] }
    : { role: 'assistant', content: JSON.stringify({ type: "final", output: 'MORPH_WORKER_OK' }) }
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
  const commands = Object.fromEntries(['morph-sender', 'morph-receiver'].map(principal => {
    const runtimeConfig = join(home, principal + '.json')
    const state = join(home, principal)
    mkdirSync(state)
    writeFileSync(runtimeConfig, JSON.stringify({
      llm: { inference_provider: 'openai_chat_compatible', api_key: 'fixture', model: 'fixture',
        endpoint: 'http://127.0.0.1:' + server.address().port + '/v1' },
      tools: { tool_search: { enabled: false } },
      mcp: { servers: [{ name: 'bridge', enable: true, type: 'stdio', command: process.execPath,
        args: [cli, 'mcp', config, principal], allowed_tools: ['send_message', 'reply'] }] },
    }))
    return [principal, {
      command: launcher, cwd: home, args: [diagnostics, morph, 'run', '--config', runtimeConfig, '--state-dir', state,
        '--no-workspace', '--skills-enabled=false', '--log-level', 'error', '--'],
      promptMode: 'argument', timeoutMs: 30_000, inheritEnv: ['HOME', 'PATH', 'NO_PROXY'],
    }]
  }))
  writeFileSync(config, JSON.stringify({ database, grants, commands }))
  bridge = new Bridge(database, grants, Object.keys(commands))
  const execute = async (target, prompt) => {
    const task = bridge.delegate('peer', 'smoke', target, prompt, target)
    await run(process.execPath, [cli, 'worker', config, '--once'], {
      env: { HOME: home, PATH: process.env.PATH, NO_PROXY: '127.0.0.1,localhost' },
      timeout: 33_000,
    })
    const finished = bridge.taskStatus('peer', task.id)
    if (finished.status !== 'succeeded') {
      throw new Error(JSON.stringify(finished) + '\n' + readFileSync(diagnostics, 'utf8').slice(-4000))
    }
    assert.equal(JSON.parse(finished.result).output, 'MORPH_WORKER_OK')
  }
  await execute('morph-sender', 'SEND_FIXTURE')
  const [request] = bridge.inbox('morph-receiver', 'smoke')
  assert.equal(request?.sender, 'morph-sender')
  assert.equal(request.body, 'MORPH_REQUEST')
  requestId = request.id
  await execute('morph-receiver', 'RECEIVE_FIXTURE')
  const replies = bridge.inbox('morph-sender', 'smoke')
  assert.equal(replies.length, 1)
  const [reply] = replies
  assert.equal(reply.sender, 'morph-receiver')
  assert.equal(reply.body, 'MORPH_REPLY')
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
