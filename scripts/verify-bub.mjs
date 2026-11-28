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

const [bub] = process.argv.slice(2)
if (!bub || !isAbsolute(bub)) throw new Error('Usage: node scripts/verify-bub.mjs <absolute bub executable>')
const run = promisify(execFile)
const directory = mkdtempSync(join(tmpdir(), 'bridge-bub-'))
const agent = join(directory, '.bub')
const project = join(directory, 'project')
const config = join(directory, 'bridge.json')
const database = join(directory, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const marker = randomUUID()
const nativePrompt = 'Send a fixture message through Bridge MCP.'
const grants = { bub: ['smoke'], peer: ['smoke'] }
let toolResult

const model = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString()
  const input = JSON.parse(raw)
  const isNative = input.messages.some(message =>
    message.role === 'user' && JSON.stringify(message.content).includes(nativePrompt))
  const tool = isNative && input.tools?.find(entry => entry.function?.name?.endsWith('send_message'))
  const output = input.messages.findLast(message => message.role === 'tool')
  if (output?.tool_call_id === 'call_bridge') toolResult = output.content
  const delta = tool && !output
    ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_bridge', type: 'function', function: {
        name: tool.function.name, arguments: JSON.stringify({
          project: 'smoke', recipient: 'peer', body: marker, key: 'native',
        }),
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
  mkdirSync(project)
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  writeFileSync(join(agent, 'config.yml'), `model: openai:fixture
api_base: http://127.0.0.1:${model.address().port}/v1
api_key: fixture
client_args:
  api_format: chat
`)
  writeFileSync(join(agent, 'mcp.json'), JSON.stringify({
    mcpServers: { bridge: { command: process.execPath, args: [cli, 'mcp', config, 'bub'] } },
  }))
  const env = { PATH: process.env.PATH, HOME: directory, BUB_HOME: agent,
    BUB_MCP_DEFERRED_TOOLS: 'false', NO_PROXY: '127.0.0.1,localhost' }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { bub: {
    command: bub, args: ['acp'], promptMode: 'acp', cwd: project,
    timeoutMs: 45_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['bub'])
  const task = bridge.delegate('peer', 'smoke', 'bub', nativePrompt, 'bub-worker')
  await run(process.execPath, [cli, 'worker', config, '--once'], { cwd: project, env, timeout: 50_000 })
  const result = bridge.taskStatus('peer', task.id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.equal(result.result.trim(), marker)
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].sender, 'bub')
  assert.equal(inbox[0].body, marker)
  assert.ok(JSON.stringify(toolResult)?.includes(inbox[0].id), 'bub did not return the persisted message ID to the model')

  console.log('PASS Bub ACP Worker returned the fixture reply and native MCP persisted the message')
} finally {
  model.close()
  model.closeAllConnections()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
