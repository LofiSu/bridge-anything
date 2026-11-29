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
let sent = false
let receipt
let bridge
const model = createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end()
  let body = ''
  for await (const chunk of req) body += chunk
  observed ||= body.includes(marker)
  const request = JSON.parse(body)
  const tool = request.tools?.find(entry => /bridge.*send[_-]message$/.test(entry.function?.name))
  const result = request.messages.findLast(entry => entry.role === 'tool' && entry.tool_call_id === 'call_bridge_fixture')
  if (result) receipt = JSON.stringify(result.content)
  const call = verifyMcp && tool && !sent
  if (call) {
    sent = true
    writeFileSync(join(project, '.snow', 'permissions.json'),
      JSON.stringify({ alwaysApprovedTools: [tool.function.name] }))
  }
  const answer = call ? { role: 'assistant', tool_calls: [{
    index: 0, id: 'call_bridge_fixture', type: 'function', function: {
      name: tool.function.name,
      arguments: JSON.stringify({ project: 'smoke', recipient: 'peer', body: marker, key: marker }),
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
  const { id } = bridge.delegate('peer', 'smoke', 'snow', 'Reply with the fixture marker ' + marker, 'native')
  await run(process.execPath, [cli, 'worker', config, '--once'], { cwd: project, env, timeout: 25_000 })
  const result = bridge.taskStatus('peer', id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.equal(result.result?.trim(), marker)
  assert.ok(observed, 'Snow did not send the delegated task to the model')
  if (verifyMcp) {
    const inbox = bridge.inbox('peer', 'smoke')
    assert.equal(inbox.length, 1, JSON.stringify({ sent, receipt }))
    assert.equal(inbox[0].sender, 'snow')
    assert.equal(inbox[0].body, marker)
    assert.ok(receipt?.includes(inbox[0].id), 'The model did not receive the persisted message ID')
  }
  console.log('PASS Snow ACP Worker persisted the local model reply' +
    (verifyMcp ? ' and returned the native MCP receipt' : ''))
} finally {
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
