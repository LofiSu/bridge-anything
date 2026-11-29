import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [binary] = process.argv.slice(2)
assert.ok(binary && isAbsolute(binary), 'Pass the absolute Ante executable path')
const run = promisify(execFile)
const dir = mkdtempSync(join(tmpdir(), 'bridge-ante-'))
const cwd = join(dir, 'workspace')
const config = join(dir, 'bridge.json')
const database = join(dir, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { ante: ['smoke'], peer: ['smoke'] }
const prompt = 'Perform the Bridge Ante acceptance task'
const answer = 'Ante completed the Bridge task'
const env = { HOME: dir, ANTE_HOME: dir, PATH: process.env.PATH }
let sawPrompt = false
let receipt
const model = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    return response.writeHead(404).end()
  }
  let body = ''
  for await (const chunk of request) body += chunk
  sawPrompt ||= body.includes(prompt)
  const base = { id: 'fixture', created: 1, model: 'gpt-4o-mini' }
  const payload = JSON.parse(body)
  const callId = 'call_bridge'
  const result = payload.messages?.find(message => message.role === 'tool' && message.tool_call_id === callId)
  if (result) receipt = JSON.stringify(result.content)
  const name = 'mcp__bridge__send_message'
  const send = !result && payload.tools?.some(tool => tool.function?.name === name)
  const call = { id: callId, type: 'function', function: { name, arguments: JSON.stringify({
    project: 'smoke', recipient: 'peer', body: 'Ante native MCP delivery', key: 'native-send',
  }) } }
  const message = send ? { role: 'assistant', content: null, tool_calls: [call] }
    : { role: 'assistant', content: answer }
  const reason = send ? 'tool_calls' : 'stop'
  const usage = { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 }
  if (!payload.stream) {
    return response.setHeader('content-type', 'application/json').end(JSON.stringify({
      ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: reason }], usage,
    }))
  }
  response.setHeader('content-type', 'text/event-stream')
  const firstDelta = send ? { ...message, tool_calls: [{ ...call, index: 0 }] } : message
  for (const [delta, finish_reason] of [[firstDelta, null], [{}, reason]]) {
    response.write('data: ' + JSON.stringify({
      ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }], ...(finish_reason ? { usage } : {}),
    }) + '\n\n')
  }
  response.end('data: [DONE]\n\n')
})

let bridge
try {
  mkdirSync(cwd)
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  writeFileSync(join(dir, 'catalog.json'), JSON.stringify({ providers: { fixture: {
    display_name: 'Fixture', base_url: 'http://127.0.0.1:' + model.address().port + '/v1',
    wire_style: 'OpenAiCompatible', credential: null,
    preferred_models: [{ id: 'gpt-4o-mini', display_name: 'Fixture', context_limit: 16000, max_tokens: 1000 }],
  } } }))
  const catalog = await run(binary, ['catalog'], { cwd, env, timeout: 10_000 })
  assert.ok(JSON.parse(catalog.stdout).providers.some(provider =>
    Object.values(provider).includes('fixture')), 'Ante did not load the isolated model catalog')
  const launcher = join(dir, 'ante-fixture')
  env.BRIDGE_ANTE_FIXTURE_BIN = binary
  env.BRIDGE_ANTE_FIXTURE_LOG = join(dir, 'ante-stderr')
  writeFileSync(launcher, '#!/bin/sh\nexec "$BRIDGE_ANTE_FIXTURE_BIN" --provider fixture --model gpt-4o-mini "$@" 2>"$BRIDGE_ANTE_FIXTURE_LOG"\n', { mode: 0o700 })
  writeFileSync(config, JSON.stringify({ database, grants, commands: { ante: {
    command: launcher, preset: 'ante', cwd, timeoutMs: 25_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  writeFileSync(join(dir, 'mcp.json'), JSON.stringify({ mcpServers: { bridge: {
    command: process.execPath, args: [cli, 'mcp', config, 'ante'], enabled_tools: ['send_message'],
  } } }))
  bridge = new Bridge(database, grants, ['ante'])
  const { id } = bridge.delegate('peer', 'smoke', 'ante', prompt, 'native')
  await run(process.execPath, [cli, 'worker', config, '--once'], { cwd, env, timeout: 30_000 })
  bridge.close()
  bridge = new Bridge(database, grants, ['ante'])
  const task = bridge.taskStatus('peer', id)
  if (task.status !== 'succeeded') {
    console.error(readFileSync(env.BRIDGE_ANTE_FIXTURE_LOG, 'utf8').slice(-4000))
  }
  assert.equal(task.status, 'succeeded', JSON.stringify(task))
  assert.ok(sawPrompt, 'The configured provider did not receive the delegated task')
  assert.ok(task.result?.split(/\r?\n/).some(line => line.trim() === answer), task.result)
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 1, receipt)
  assert.equal(inbox[0].sender, 'ante')
  assert.equal(inbox[0].body, 'Ante native MCP delivery')
  assert.ok(receipt?.includes(inbox[0].id), 'Ante model must receive the persisted message ID')
  console.log('PASS Native Ante completed delegation, dispatched a Bridge message, and returned its persisted receipt')
} finally {
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
