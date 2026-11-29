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
let requestedSend = false
const toolNames = new Set()
let receipt
const callId = 'call_bridge_send'
const model = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    return response.writeHead(404).end()
  }
  let body = ''
  for await (const chunk of request) body += chunk
  observed ||= body.includes(prompt)
  const payload = JSON.parse(body)
  const result = payload.messages.findLast(entry => entry.role === 'tool' && entry.tool_call_id === callId)
  if (result) receipt = JSON.stringify(result.content)
  for (const entry of payload.tools ?? []) if (entry.function?.name) toolNames.add(entry.function.name)
  const tool = payload.tools?.find(entry => /^mcp__bridge__send_message$/.test(entry.function?.name))
  const send = !requestedSend && tool
  if (send) requestedSend = true
  const message = send ? { role: 'assistant', content: null, tool_calls: [{
    id: callId, type: 'function', function: {
      name: tool.function.name,
      arguments: JSON.stringify({ project: 'smoke', recipient: 'peer', body: answer, key: 'fixture-send' }),
    },
  }] } : { role: 'assistant', content: answer }
  const finishReason = send ? 'tool_calls' : 'stop'
  const base = { id: 'fixture', created: 1, model: 'test-model' }
  if (!payload.stream) {
    return response.setHeader('content-type', 'application/json').end(JSON.stringify({
      ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finishReason }],
      usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
    }))
  }
  response.setHeader('content-type', 'text/event-stream')
  const streamingMessage = send ? { ...message, tool_calls: [{ ...message.tool_calls[0], index: 0 }] } : message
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
  const { id } = bridge.delegate('peer', 'smoke', 'empryo', prompt, 'native')
  await run(process.execPath, [cli, 'worker', config, '--once'], { cwd: project, env, timeout: 45_000 })
  bridge.close()
  bridge = new Bridge(database, grants, ['empryo'])
  const result = bridge.taskStatus('peer', id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.ok(observed, 'The loopback model did not receive the delegated prompt')
  assert.equal(result.result?.trim(), answer)
  const [message] = bridge.inbox('peer', 'smoke')
  assert.ok(message, JSON.stringify({ requestedSend, receipt, tools: [...toolNames] }))
  assert.equal(message.sender, 'empryo')
  assert.equal(message.body, answer)
  assert.ok(receipt?.includes(message.id), 'The model did not receive the durable delivery ID')
  console.log('PASS Empryo Worker persisted its answer and the MCP delivery receipt matched')
} finally {
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
