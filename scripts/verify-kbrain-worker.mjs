import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [binary] = process.argv.slice(2)
assert.ok(binary && isAbsolute(binary), 'Pass the absolute K-brain executable path')
const run = promisify(execFile)
const dir = mkdtempSync(join(tmpdir(), 'bridge-kbrain-'))
const cwd = join(dir, 'workspace')
const config = join(dir, 'bridge.json')
const database = join(dir, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { liveagent: ['smoke'], peer: ['smoke'] }
const prompt = 'Perform the Bridge K-brain acceptance task'
const answer = 'K-brain completed the Bridge task'
const env = { HOME: dir, LIVEAGENT_HOME: dir }
let sawPrompt = false
let receipt
const offeredTools = new Set()
const model = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    return response.writeHead(404).end()
  }
  let body = ''
  for await (const chunk of request) body += chunk
  sawPrompt ||= body.includes(prompt)
  const base = { id: 'fixture', created: 1, model: 'fixture' }
  const payload = JSON.parse(body)
  const toolResult = payload.messages.find(message => message.role === 'tool' && message.tool_call_id === 'bridge-send')
  if (toolResult) receipt = JSON.stringify(toolResult.content)
  const name = 'mcp__bridge__send_message'
  for (const tool of payload.tools ?? []) offeredTools.add(tool.function?.name)
  const shouldCall = !toolResult && payload.tools?.some(tool => tool.function?.name === name)
  const message = shouldCall
    ? { role: 'assistant', content: null, tool_calls: [{
      id: 'bridge-send', type: 'function', function: { name, arguments: JSON.stringify({
        project: 'smoke', recipient: 'peer', body: 'K-brain native delivery', key: 'native-send',
      }) },
    }] }
    : { role: 'assistant', content: answer }
  const reason = shouldCall ? 'tool_calls' : 'stop'
  if (!payload.stream) {
    return response.setHeader('content-type', 'application/json').end(JSON.stringify({
      ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: reason }],
    }))
  }
  response.setHeader('content-type', 'text/event-stream')
  const first = shouldCall ? { ...message, tool_calls: [{ ...message.tool_calls[0], index: 0 }] } : message
  for (const [delta, finish_reason] of [[first, null], [{}, reason]]) {
    response.write('data: ' + JSON.stringify({
      ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
  }
  response.end('data: [DONE]\n\n')
})

let bridge
try {
  mkdirSync(cwd)
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    defaultProvider: 'fixture', defaultModel: 'fixture',
    providers: { fixture: {
      name: 'Fixture', type: 'codex', baseUrl: 'http://127.0.0.1:' + model.address().port + '/v1',
      api: 'openai-completions', requestFormat: 'openai-completions', apiKey: 'fixture',
      models: [{ id: 'fixture', displayName: 'Fixture', input: ['text'], contextWindow: 16000, maxTokens: 1000 }],
    } },
  }))
  writeFileSync(config, JSON.stringify({ database, grants, commands: { liveagent: {
    command: process.execPath, args: [fileURLToPath(new URL('./fixtures/kbrain-acp-ready.mjs', import.meta.url)), binary],
    promptMode: 'acp',
    acpMcpServers: [{ name: 'bridge', command: process.execPath, args: [cli, 'mcp', config, 'liveagent'] }],
    cwd, timeoutMs: 25_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  await run(binary, ['mcp', 'add', 'bridge', '--', process.execPath, cli, 'mcp', config, 'liveagent'],
    { cwd, env, timeout: 15_000 })
  const discovery = await run(binary, ['mcp', 'test', 'bridge'], { cwd, env, timeout: 15_000 })
  assert.match(discovery.stdout + discovery.stderr, /connected .*11 tools/)
  await run(binary, ['mcp', 'remove', 'bridge'], { cwd, env, timeout: 15_000 })
  const headless = run(binary, ['run', '--quiet', '--no-session', '--timeout', '20s', '--', prompt],
    { cwd, env, timeout: 25_000, killSignal: 'SIGKILL' })
  headless.child.stdin.end()
  assert.equal((await headless).stdout.trim(), answer)
  assert.ok(sawPrompt)
  sawPrompt = false
  offeredTools.clear()
  bridge = new Bridge(database, grants, ['liveagent'])
  const { id } = bridge.delegate('peer', 'smoke', 'liveagent', prompt, 'native')
  await run(process.execPath, [cli, 'worker', config, '--once'], { cwd, env, timeout: 30_000 })
  bridge.close()
  bridge = new Bridge(database, grants, ['liveagent'])
  const task = bridge.taskStatus('peer', id)
  assert.equal(task.status, 'succeeded', JSON.stringify(task))
  assert.ok(sawPrompt)
  assert.equal(task.result?.trim(), answer)
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 1, JSON.stringify({ receipt, offeredTools: [...offeredTools] }))
  assert.equal(inbox[0].sender, 'liveagent')
  assert.equal(inbox[0].body, 'K-brain native delivery')
  assert.ok(receipt?.includes(inbox[0].id), 'K-brain model must receive the persisted message ID')
  console.log('PASS Native K-brain completed a delegated task and persisted its MCP message')
} finally {
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
