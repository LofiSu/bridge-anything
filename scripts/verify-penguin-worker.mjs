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

const [binary] = process.argv.slice(2)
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
const model = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/responses') return response.writeHead(404).end()
  let body = ''
  for await (const chunk of request) body += chunk
  sawPrompt ||= body.includes(prompt)
  const metadata = { id: 'resp_bridge', object: 'response', created_at: 1,
    model: 'fixture', status: 'completed', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
  const input = JSON.parse(body)
  const output = input.input?.find?.(item => item.type === 'function_call_output' && item.call_id === 'call_bridge')
  if (output) receipt = JSON.stringify(output.output)
  const name = 'mcp__bridge__send_message'
  const send = !output && input.tools?.some(tool => tool.type === 'function' && tool.name === name)
  const parameters = JSON.stringify({ project: 'smoke', recipient: 'peer', body: 'Penguin native MCP delivery', key: 'native-send' })
  const part = { type: 'output_text', text: answer, annotations: [] }
  const item = send
    ? { id: 'fc_bridge', type: 'function_call', name, call_id: 'call_bridge', status: 'completed', arguments: parameters }
    : { id: 'msg_bridge', type: 'message', role: 'assistant', status: 'completed', content: [part] }
  const location = { item_id: item.id, output_index: 0, content_index: 0 }
  let sequence = 0
  const event = (type, data) => response.write('event: ' + type + '\ndata: ' +
    JSON.stringify({ type, sequence_number: sequence++, ...data }) + '\n\n')
  response.setHeader('content-type', 'text/event-stream')
  event('response.created', { response: { ...metadata, status: 'in_progress', output: [] } })
  event('response.output_item.added', { output_index: 0,
    item: { ...item, status: 'in_progress', ...(send ? { arguments: '' } : { content: [] }) } })
  if (send) {
    event('response.function_call_arguments.delta', { item_id: item.id, output_index: 0, delta: parameters })
    event('response.function_call_arguments.done', { item_id: item.id, output_index: 0, arguments: parameters, name })
  } else {
    event('response.content_part.added', { ...location, part: { ...part, text: '' } })
    event('response.output_text.delta', { ...location, delta: answer, logprobs: [] })
    event('response.output_text.done', { ...location, text: answer, logprobs: [] })
    event('response.content_part.done', { ...location, part })
  }
  event('response.output_item.done', { output_index: 0, item })
  event('response.completed', { response: { ...metadata, output: [item] } })
  response.end()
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
client_type = "openai-responses"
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
  assert.equal(task.result?.trim(), answer)
  console.log('PASS Native Penguin completed a delegated task and Bridge persisted its answer')
  const { port } = JSON.parse(readFileSync(join(dir, 'server.lock'), 'utf8'))
  const token = readFileSync(join(dir, 'api-token'), 'utf8').trim()
  const agentConfig = 'http://localhost:' + port + '/api/projects/default_project/agents/default_agent/config'
  const entry = { name: 'bridge', config: {
    command: process.execPath, args: [cli, 'mcp', config, 'penguin'],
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
  assert.equal(inbox.length, 1, receipt)
  assert.equal(inbox[0].sender, 'penguin')
  assert.equal(inbox[0].body, 'Penguin native MCP delivery')
  assert.ok(receipt?.includes(inbox[0].id), 'Penguin model must receive the persisted message ID')
  console.log('PASS Native Penguin dispatched a Bridge message and received its persisted receipt')
} finally {
  server?.kill()
  await closed?.catch(() => {})
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
