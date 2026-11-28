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

const [nanobot] = process.argv.slice(2)
if (!nanobot || !isAbsolute(nanobot)) throw new Error('Usage: node scripts/verify-nanobot.mjs <absolute nanobot executable>')
const run = promisify(execFile)
const directory = mkdtempSync(join(tmpdir(), 'bridge-nanobot-'))
const agent = join(directory, '.nanobot')
const project = join(directory, 'project')
const workerDirectory = join(directory, 'worker')
const config = join(directory, 'bridge.json')
const database = join(directory, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const marker = randomUUID()
const workerPrompt = '--nanobot-worker-' + marker
const nativePrompt = 'Send a fixture message through Bridge MCP.'
const grants = { nanobot: ['smoke'], peer: ['smoke'] }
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
  const isNative = input.messages.some(message =>
    message.role === 'user' && JSON.stringify(message.content).includes(nativePrompt))
  const tool = isNative && input.tools?.find(entry => entry.function?.name?.endsWith('send_message'))
  const output = input.messages.findLast(message => message.role === 'tool')
  if (output?.tool_call_id === 'call_bridge') toolResult = output.content
  receivedWorkerPrompt ||= input.messages.some(message =>
    message.role === 'user' && JSON.stringify(message.content).includes(workerPrompt))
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
  mkdirSync(workerDirectory)
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  const settings = {
    providers: { custom: { apiBase: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'fixture' } },
    modelPresets: { Fixture: { provider: 'custom', model: 'fixture', maxTokens: 1024 } },
    agents: { defaults: { workspace: project, modelPreset: 'Fixture' } },
    tools: { restrictToWorkspace: true, exec: { enable: false }, mcpServers: { bridge: { command: process.execPath, args: [cli, 'mcp', config, 'nanobot'] } } },
  }
  writeFileSync(join(agent, 'config.json'), JSON.stringify(settings))
  const env = { PATH: process.env.PATH, HOME: directory }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { nanobot: {
    command: nanobot, preset: 'nanobot', cwd: workerDirectory,
    timeoutMs: 30_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['nanobot'])
  const options = { cwd: project, env, timeout: 40_000 }
  await run(nanobot, ['agent', '--session=cli:native', '--message=' + nativePrompt], options)
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].sender, 'nanobot')
  assert.equal(inbox[0].body, marker)
  assert.ok(JSON.stringify(toolResult)?.includes(inbox[0].id), 'nanobot did not return the persisted message ID to the model')

  const task = bridge.delegate('peer', 'smoke', 'nanobot', workerPrompt, 'nanobot-worker')
  await run(process.execPath, [cli, 'worker', config, '--once'], options)
  const result = bridge.taskStatus('peer', task.id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.equal(result.result.trim().split(/\r?\n/).at(-1), marker)
  assert.ok(receivedWorkerPrompt, 'fixture did not receive the literal Worker prompt')
  console.log('PASS nanobot native MCP persisted the message and the Worker returned the fixture result')
} finally {
  model.close()
  model.closeAllConnections()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
