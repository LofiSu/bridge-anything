import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [binary, option] = process.argv.slice(2)
const probeDispatch = option === '--probe-dispatch'
assert.ok(binary && isAbsolute(binary), 'Pass the absolute Penguin executable path')
const dir = mkdtempSync(join(tmpdir(), 'bridge-penguin-'))
const workspace = join(dir, 'workspace')
const project = join(dir, 'default_project')
const config = join(dir, 'bridge.json')
const database = join(dir, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const adapter = fileURLToPath(new URL('../dist/adapters/penguin-worker.js', import.meta.url))
const grants = { penguin: ['smoke'], peer: ['smoke'] }
const prompt = 'Perform the Bridge Penguin acceptance task'
const answer = 'Penguin completed the Bridge task'
const env = { HOME: dir, PENGUIN_HOME: dir, PATH: process.env.PATH }
let sawPrompt = false
let receipt
let returnedArgumentKeys
let modelRequests = 0
const model = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return response.writeHead(404).end()
  let body = ''
  for await (const chunk of request) body += chunk
  sawPrompt ||= body.includes(prompt)
  const payload = JSON.parse(body)
  modelRequests++
  const output = payload.messages?.find(message => message.role === 'tool' && message.tool_call_id === 'call_bridge')
  if (output) {
    receipt = JSON.stringify(output.content)
    const call = payload.messages.flatMap(message => message.tool_calls ?? [])
      .find(tool => tool.id === 'call_bridge')
    returnedArgumentKeys = Object.keys(JSON.parse(call?.function?.arguments || '{}'))
  }
  const name = 'mcp__bridge__send_message'
  const send = !output && payload.tools?.some(tool => tool.function?.name === name)
  const message = send ? { role: 'assistant', content: null, tool_calls: [{
    id: 'call_bridge', type: 'function', function: { name, arguments: JSON.stringify({
      project: 'smoke', recipient: 'peer', body: 'Penguin native MCP delivery', key: 'native-send',
    }) },
  }] } : { role: 'assistant', content: answer }
  const reason = send ? 'tool_calls' : 'stop'
  const base = { id: 'fixture-' + modelRequests, created: 1, model: 'fixture' }
  const usage = { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 }
  if (!payload.stream) {
    return response.setHeader('content-type', 'application/json').end(JSON.stringify({
      ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: reason }], usage,
    }))
  }
  const deltas = send
    ? [
        { role: 'assistant' },
        { tool_calls: [{ index: 0, id: 'call_bridge', type: 'function', function: { name, arguments: '' } }] },
        { tool_calls: [{ index: 0, function: { arguments: message.tool_calls[0].function.arguments } }] },
      ]
    : [message]
  response.setHeader('content-type', 'text/event-stream')
  for (const [delta, finish_reason] of [...deltas.map(delta => [delta, null]), [{}, reason]]) {
    response.write('data: ' + JSON.stringify({
      ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason ? { usage } : {}),
    }) + '\n\n')
  }
  response.end('data: [DONE]\n\n')
})

let server, closed, bridge
try {
  mkdirSync(workspace)
  mkdirSync(project)
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  writeFileSync(join(project, '.project_config.toml'), `
default_model = { provider = "fixture", model_id = "fixture" }
[providers.fixture]
base_url = "http://127.0.0.1:${model.address().port}/v1"
client_type = "openai-chat"
api_key = "fixture"
[[models]]
provider = "fixture"
model_id = "fixture"
display_name = "Acceptance fixture"
context_window = 16000
max_tokens = 1000
`)
  server = spawn(binary, ['server'], { cwd: workspace, env: { ...env, PORT: '0' },
    stdio: ['ignore', 'ignore', 'inherit'] })
  closed = once(server, 'close')
  const startupFiles = ['server.lock', 'api-token'].map(name => join(dir, name))
  for (let attempt = 0; !startupFiles.every(path => existsSync(path)); attempt++) {
    assert.ok(attempt < 100 && server.exitCode === null, 'Penguin server did not start')
    await delay(100)
  }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { penguin: {
    command: process.execPath, args: [adapter, binary], promptMode: 'argument',
    cwd: workspace, timeoutMs: 60_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['penguin'])
  const { id } = bridge.delegate('peer', 'smoke', 'penguin', prompt, 'native')
  await promisify(execFile)(process.execPath, [cli, 'worker', config, '--once'],
    { cwd: workspace, env, timeout: 65_000 })
  bridge.close()
  bridge = new Bridge(database, grants, ['penguin'])
  const task = bridge.taskStatus('peer', id)
  assert.equal(task.status, 'succeeded', JSON.stringify(task))
  assert.ok(sawPrompt, 'The local model did not receive the delegated task')
  assert.equal(task.result?.trim(), answer, 'Unexpected reply after ' + modelRequests + ' model requests')
  console.log('PASS Native Penguin completed a delegated task and Bridge persisted its answer')
  const { port } = JSON.parse(readFileSync(join(dir, 'server.lock'), 'utf8'))
  const token = readFileSync(join(dir, 'api-token'), 'utf8').trim()
  const agentConfig = 'http://localhost:' + port + '/api/projects/default_project/agents/default_agent/config'
  const wireAudit = join(dir, 'mcp-wire.jsonl')
  const wire = fileURLToPath(new URL('./fixtures/penguin-mcp-wire.mjs', import.meta.url))
  const bridgeArgs = [cli, 'mcp', config, 'penguin']
  const entry = { name: 'bridge', config: {
    command: process.execPath, args: probeDispatch ? [wire, wireAudit, ...bridgeArgs] : bridgeArgs,
  } }
  const probe = await fetch(agentConfig + '/mcp-test', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(entry),
    signal: AbortSignal.timeout(15_000),
  })
  const discovery = await probe.json()
  assert.ok(probe.ok, 'Penguin MCP probe returned HTTP ' + probe.status + ' (' +
    (discovery.error?.code ?? 'no error code') + ')')
  assert.equal(discovery.ok, true, JSON.stringify(discovery))
  for (const tool of ['send_message', 'inbox_list', 'reply']) {
    assert.ok(discovery.tools?.includes('mcp__bridge__' + tool), JSON.stringify(discovery))
  }
  console.log('PASS Native Penguin discovered Bridge message tools')
  if (probeDispatch) {
    const saved = await fetch(agentConfig, {
      method: 'PUT',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ config: { mcpServers: [entry] } }),
      signal: AbortSignal.timeout(15_000),
    })
    assert.ok(saved.ok, 'Penguin connector registration returned HTTP ' + saved.status)
    const delegated = bridge.delegate('peer', 'smoke', 'penguin', 'Send one Bridge message', 'native-mcp')
    await promisify(execFile)(process.execPath, [cli, 'worker', config, '--once'],
      { cwd: workspace, env, timeout: 65_000 })
    assert.equal(bridge.taskStatus('peer', delegated.id).status, 'succeeded')
    const inbox = bridge.inbox('peer', 'smoke')
    assert.equal(inbox.length, 1, JSON.stringify({ returnedArgumentKeys, receipt, wire: existsSync(wireAudit) ? readFileSync(wireAudit, 'utf8') : null }))
    assert.equal(inbox[0].sender, 'penguin')
    assert.equal(inbox[0].body, 'Penguin native MCP delivery')
    assert.ok(receipt?.includes(inbox[0].id), 'Penguin model must receive the persisted message ID')
    console.log('PASS Native Penguin dispatched a Bridge message and received its persisted receipt')
  }
} finally {
  server?.kill()
  await closed?.catch(() => {})
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
