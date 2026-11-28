import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [omp] = process.argv.slice(2)
if (!omp || !isAbsolute(omp)) throw new Error('Usage: node scripts/verify-omp.mjs <absolute omp executable>')
const run = promisify(execFile)
const directory = mkdtempSync(join(tmpdir(), 'bridge-omp-'))
const agent = join(directory, 'agent')
const project = join(directory, 'project')
const overlay = join(directory, 'settings.yml')
const config = join(directory, 'bridge.json')
const database = join(directory, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const marker = randomUUID()
const workerPrompt = '--omp-worker-' + marker
const grants = { omp: ['smoke'], peer: ['smoke'] }
let toolResult
let receivedWorkerPrompt = false

const model = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString()
  const input = JSON.parse(raw)
  const tool = input.tools?.find(entry => entry.function?.name?.endsWith('send_message'))
  const output = input.messages.findLast(message => message.role === 'tool')
  if (output?.tool_call_id === 'call_bridge') toolResult = output.content
  receivedWorkerPrompt ||= input.messages.some(message =>
    message.role === 'user' && JSON.stringify(message.content).includes(workerPrompt))
  const delta = tool && !output
    ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_bridge', type: 'function', function: {
        name: tool.function.name, arguments: JSON.stringify({ project: 'smoke', recipient: 'peer', body: marker, key: 'native' }),
      } }] }
    : { role: 'assistant', content: marker }
  res.setHeader('content-type', 'text/event-stream')
  const finish = delta.tool_calls ? 'tool_calls' : 'stop'
  for (const [content, finish_reason] of [[delta, null], [{}, finish]]) {
    const frame = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta: content, finish_reason }] }
    res.write(`data: ${JSON.stringify(frame)}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})

let bridge
try {
  mkdirSync(agent)
  mkdirSync(join(project, '.omp'), { recursive: true })
  await run('git', ['init', '-q', project], { timeout: 5000 })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  writeFileSync(join(agent, 'models.yml'), JSON.stringify({ providers: { bridgefixture: {
    baseUrl: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'fixture', api: 'openai-completions',
    models: [{ id: 'fixture', name: 'Bridge fixture', reasoning: false, input: ['text'], contextWindow: 128000, maxTokens: 4096 }],
  } } }))
  writeFileSync(overlay, 'tools:\n  commands: false\nmcp:\n  shared: false\n  startupTimeoutMs: 0\n')
  writeFileSync(join(project, '.omp', 'mcp.json'), JSON.stringify({ mcpServers: { bridge: {
    type: 'stdio', command: process.execPath, args: [cli, 'mcp', config, 'omp'],
  } } }))
  const env = { PATH: process.env.PATH, PI_CONFIG_DIR: join(directory, 'omp-config'),
    PI_CODING_AGENT_DIR: agent, PI_NATIVES_DIR: join(directory, 'natives') }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { omp: {
    command: omp, preset: 'omp', cwd: project, timeoutMs: 30_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['omp'])
  const options = { cwd: project, env, timeout: 40_000 }
  const native = run(omp, ['--config', overlay, '--print', '--no-session', '--no-judge', '--no-spotlight',
    '--model', 'bridgefixture/fixture', '--', 'Send a fixture message through Bridge MCP.'], options)
  native.child.stdin.end()
  await native
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].sender, 'omp')
  assert.equal(inbox[0].body, marker)
  assert.ok(JSON.stringify(toolResult)?.includes(inbox[0].id), 'omp did not return the persisted message ID to the model')

  const task = bridge.delegate('peer', 'smoke', 'omp', workerPrompt, 'omp-worker')
  await run(process.execPath, [cli, 'worker', config, '--once'], options)
  const result = bridge.taskStatus('peer', task.id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.equal(result.result.trim(), marker)
  assert.ok(receivedWorkerPrompt, 'fixture did not receive the literal Worker prompt')
  console.log('PASS omp native MCP persisted the message and the Worker returned the fixture result')
} finally {
  model.close()
  model.closeAllConnections()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
