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

const [executable] = process.argv.slice(2)
if (!executable || !isAbsolute(executable)) {
  throw new Error('Usage: node scripts/verify-command-code.mjs <absolute cmd executable>')
}
const run = promisify(execFile)
const directory = mkdtempSync(join(tmpdir(), 'bridge-command-code-'))
const project = join(directory, 'project')
const user = join(directory, 'user')
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const launcher = join(directory, 'cmd-fixture')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { commandcode: ['smoke'], peer: ['smoke'] }
const marker = randomUUID()
const workerPrompt = 'Complete the delegated fixture ' + marker
const messagePrompt = 'Send a test message through Bridge MCP.'
const sendTool = 'mcp__bridge__send_message'
let toolOutput
let sawWorkerPrompt = false
const fixture = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const input = JSON.parse(Buffer.concat(chunks).toString())
  const messages = input.messages
  const hasPrompt = prompt => messages.some(message =>
    message.role === 'user' && JSON.stringify(message.content).includes(prompt))
  const isMessageTurn = hasPrompt(messagePrompt)
  sawWorkerPrompt ||= hasPrompt(workerPrompt)
  const results = messages.filter(message => message.role === 'tool')
  const discovery = results.find(message => message.tool_call_id === 'call_search')
  const sent = results.find(message => message.tool_call_id === 'call_send')
  if (sent) toolOutput = sent.content
  const toolCall = (id, name, args) => ({
    role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  })
  let delta = { role: 'assistant', content: marker }
  if (isMessageTurn && !sent) {
    if (discovery?.content.includes(sendTool)) {
      delta = toolCall('call_send', sendTool, { project: 'smoke', recipient: 'peer', key: 'fixture', body: marker })
    } else if (!discovery && input.tools?.some(tool => tool.function?.name === 'search_tools')) {
      delta = toolCall('call_search', 'search_tools', { query: 'select:' + sendTool })
    }
  }
  res.setHeader('content-type', 'text/event-stream')
  const responseId = randomUUID()
  for (const [content, finish_reason] of [[delta, null], [{}, delta.tool_calls ? 'tool_calls' : 'stop']]) {
    const frame = { id: responseId, object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta: content, finish_reason }] }
    res.write(`data: ${JSON.stringify(frame)}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})

let bridge
try {
  mkdirSync(join(project, '.commandcode'), { recursive: true })
  mkdirSync(join(user, '.commandcode'), { recursive: true })
  await run('git', ['init', '-q', project], { timeout: 5000 })
  fixture.listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  const origin = `http://127.0.0.1:${fixture.address().port}`
  writeFileSync(join(user, '.commandcode', 'providers.json'), JSON.stringify({ provider: { fixture: {
    name: 'Bridge fixture', api: 'openai-completions', baseURL: origin + '/v1',
    apiKey: false, models: { fixture: { name: 'Bridge fixture' } },
  } } }))
  writeFileSync(join(project, '.commandcode', 'settings.json'), JSON.stringify({ permissions: { allow: [sendTool] } }))
  writeFileSync(launcher, `#!/usr/bin/env node
const { spawnSync } = require('node:child_process')
const child = spawnSync(${JSON.stringify(executable)}, ['--local-only', '--model', 'fixture/fixture', ...process.argv.slice(2)], { stdio: 'inherit' })
process.exitCode = child.status ?? 1
`, { mode: 0o700 })
  const env = { PATH: process.env.PATH, USERPROFILE: user, COMMANDCODE_SKIP_UPDATES: '1',
    DO_NOT_TRACK: '1', COMMAND_CODE_API_KEY: 'fixture', COMMANDCODE_API_URL: origin }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { commandcode: {
    command: launcher, preset: 'command-code', cwd: project, timeoutMs: 20_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['commandcode'])
  const options = { cwd: project, env, timeout: 25_000 }
  await run(executable, ['mcp', 'add', 'bridge', '--scope', 'project', '--', process.execPath, cli, 'mcp', config, 'commandcode'], options)
  const native = run(launcher, ['--print', '--permission-mode', 'dont-ask', '--trust',
    '--max-turns', '4', '--no-session', '--skip-onboarding', '--output-format', 'text'], options)
  native.child.stdin.end(messagePrompt)
  assert.equal((await native).stdout.trim(), marker)
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].sender, 'commandcode')
  assert.equal(inbox[0].body, marker)
  assert.ok(JSON.stringify(toolOutput)?.includes(inbox[0].id), 'Command Code did not return the stored ID to the model')

  const task = bridge.delegate('peer', 'smoke', 'commandcode', workerPrompt, 'command-code-worker')
  await run(process.execPath, [cli, 'worker', config, '--once'], options)
  const result = bridge.taskStatus('peer', task.id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.equal(result.result.trim(), marker)
  assert.ok(sawWorkerPrompt, 'the local model did not receive the delegated prompt')
  console.log('PASS Command Code native MCP dispatch and Worker execution')
} finally {
  fixture.close()
  fixture.closeAllConnections()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
