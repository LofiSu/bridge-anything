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

const [binary, option] = process.argv.slice(2)
if (!binary || !isAbsolute(binary) || (option !== undefined && option !== '--mcp')) {
  throw new Error('Usage: node scripts/verify-snow-worker.mjs <absolute Snow executable> [--mcp]')
}
const verifyMcp = option === '--mcp'
const run = promisify(execFile)
const directory = mkdtempSync(join(tmpdir(), 'bridge-snow-'))
const profile = join(directory, '.snow')
const project = join(directory, 'project')
const config = join(directory, 'bridge.json')
const database = join(directory, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { snow: ['smoke'], peer: ['smoke'] }
const marker = randomUUID()
let observed = false
const incomingBody = randomUUID()
const actions = [
  { id: 'call_inbox', name: /bridge.*inbox[_-]list$/, args: { project: 'smoke' } },
  { id: 'call_reply', name: /bridge.*reply$/, args: { body: marker, key: marker } },
  { id: 'call_send', name: /bridge.*send[_-]message$/,
    args: { project: 'smoke', recipient: 'peer', body: marker, key: 'standalone' } },
]
let nextAction = 0
const receipts = new Map()
let incoming
let bridge
const model = createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end()
  let body = ''
  for await (const chunk of req) body += chunk
  observed ||= body.includes(marker)
  const request = JSON.parse(body)
  for (const message of request.messages) {
    if (message.role === 'tool') receipts.set(message.tool_call_id, JSON.stringify(message.content))
  }
  const action = actions[nextAction]
  const tool = verifyMcp && action && request.tools?.find(entry => action.name.test(entry.function?.name))
  const ready = nextAction === 0 || receipts.has(actions[nextAction - 1].id)
  const call = tool && ready
  let args
  if (call) {
    if (nextAction === 0) {
      const names = request.tools.map(entry => entry.function?.name)
      writeFileSync(join(project, '.snow', 'permissions.json'), JSON.stringify({
        alwaysApprovedTools: actions.map(entry => names.find(name => entry.name.test(name))).filter(Boolean),
      }))
    }
    args = { ...action.args }
    if (action.id === 'call_reply') {
      // Use the ID from the tool result, not the seeded message object.
      const response = JSON.parse(receipts.get('call_inbox'))
      const entry = JSON.parse(response).messages.find(message => message.body === incomingBody)
      args.id = entry.id
    }
    nextAction++
  }
  const answer = call ? { role: 'assistant', tool_calls: [{
    index: 0, id: action.id, type: 'function', function: {
      name: tool.function.name,
      arguments: JSON.stringify(args),
    },
  }] } : { role: 'assistant', content: marker }
  res.setHeader('content-type', 'text/event-stream')
  for (const [delta, finish_reason] of [[answer, null], [{}, call ? 'tool_calls' : 'stop']]) {
    const frame = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta, finish_reason }] }
    res.write('data: ' + JSON.stringify(frame) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
})

try {
  mkdirSync(profile)
  mkdirSync(project)
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  writeFileSync(join(profile, 'config.json'), JSON.stringify({ snowcfg: {
    baseUrl: 'http://127.0.0.1:' + model.address().port + '/v1', baseUrlMode: 'base',
    apiKey: 'fixture', requestMethod: 'chat', advancedModel: 'fixture', basicModel: 'fixture',
  } }))
  const env = { HOME: directory, SNOW_CONFIG_DIR: profile, PATH: process.env.PATH }
  if (verifyMcp) {
    mkdirSync(join(project, '.snow'))
    writeFileSync(join(profile, 'settings.json'), JSON.stringify({
      mcpServers: { bridge: { type: 'stdio', command: process.execPath, args: [cli, 'mcp', config, 'snow'] } },
    }))
  }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { snow: {
    command: binary, args: ['--acp'], promptMode: 'acp', cwd: project,
    timeoutMs: 20_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['snow'])
  if (verifyMcp) incoming = bridge.send('peer', 'smoke', 'snow', incomingBody, 'incoming')
  const { id } = bridge.delegate('peer', 'smoke', 'snow', 'Reply with the fixture marker ' + marker, 'native')
  await run(process.execPath, [cli, 'worker', config, '--once'], { cwd: project, env, timeout: 25_000 })
  const result = bridge.taskStatus('peer', id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.equal(result.result?.trim(), marker)
  assert.ok(observed, 'Snow did not send the delegated task to the model')
  if (verifyMcp) {
    const inbox = bridge.inbox('peer', 'smoke')
    assert.equal(inbox.length, 2, JSON.stringify([...receipts]))
    const reply = inbox.find(message => message.conversation === incoming.conversation)
    const send = inbox.find(message => message.conversation !== incoming.conversation)
    for (const message of [reply, send]) {
      assert.equal(message?.sender, 'snow')
      assert.equal(message.body, marker)
    }
    assert.ok(receipts.get('call_inbox')?.includes(incoming.id))
    assert.ok(receipts.get('call_reply')?.includes(reply.id))
    assert.ok(receipts.get('call_send')?.includes(send.id))
  }
  console.log('PASS Snow ACP Worker persisted the local model reply' +
    (verifyMcp ? ' and verified native MCP inbox, reply, and send receipts' : ''))
} finally {
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
