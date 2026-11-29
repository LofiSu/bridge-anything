import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [binary] = process.argv.slice(2)
if (!binary || !isAbsolute(binary)) throw new Error('Usage: node scripts/verify-atomcode-mcp.mjs <absolute AtomCode executable>')
const run = promisify(execFile)
const directory = mkdtempSync(join(tmpdir(), 'bridge-atomcode-'))
const project = join(directory, 'project')
const profile = join(directory, '.atomcode')
const config = join(directory, 'bridge.json')
const database = join(directory, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { atomcode: ['smoke'], peer: ['smoke'] }
const marker = randomUUID()
const toolName = 'mcp__bridge__send_message'
let receipt
const fixture = createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end()
  let body = ''
  for await (const chunk of req) body += chunk
  const input = JSON.parse(body)
  const tool = input.tools?.find(entry => entry.function?.name === toolName)
  const sendResult = input.messages.findLast(entry => entry.role === 'tool' && entry.tool_call_id === 'call_send')
  if (sendResult) receipt = JSON.stringify(sendResult.content)
  const searched = input.messages.some(entry => entry.role === 'tool' && entry.tool_call_id === 'call_search')
  const action = sendResult ? null : tool ? {
    id: 'call_send', name: toolName, args: { project: 'smoke', recipient: 'peer', body: marker, key: marker },
  } : searched ? null : {
    id: 'call_search', name: 'mcp_search', args: { query: toolName },
  }
  const delta = action ? { role: 'assistant', tool_calls: [{
    index: 0, id: action.id, type: 'function',
    function: { name: action.name, arguments: JSON.stringify(action.args) },
  }] } : { role: 'assistant', content: marker }
  res.setHeader('content-type', 'text/event-stream')
  for (const [chunk, finish_reason] of [[delta, null], [{}, action ? 'tool_calls' : 'stop']]) {
    const frame = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta: chunk, finish_reason }] }
    res.write('data: ' + JSON.stringify(frame) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
})

let bridge
try {
  mkdirSync(project)
  mkdirSync(profile)
  await new Promise((resolve, reject) => fixture.once('error', reject).listen(0, '127.0.0.1', resolve))
  writeFileSync(join(profile, 'config.toml'), `default_provider = "fixture"
default_model = "fixture"

[provider_accounts.fixture]
provider = "openai-compatible"
base_url = "http://127.0.0.1:${fixture.address().port}/v1"
api_key = "fixture"

[models.fixture]
account = "fixture"
model = "fixture"
context_window = 128000
max_tokens = 1024
`)
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ permissions: { allow: [toolName] } }))
  writeFileSync(config, JSON.stringify({ database, grants }), { mode: 0o600 })
  bridge = new Bridge(database, grants)
  const env = { HOME: directory, ATOMCODE_HOME: profile, PATH: process.env.PATH }
  const options = { env, cwd: project, timeout: 20_000 }
  const args = [cli, 'mcp', config, 'atomcode']
  await run(binary, ['mcp', '--no-telemetry', 'add', '--global', 'bridge', process.execPath, ...args], options)
  const { mcpServers } = JSON.parse(readFileSync(join(profile, 'mcp.json'), 'utf8'))
  assert.equal(mcpServers.bridge.command, process.execPath)
  assert.deepEqual(mcpServers.bridge.args, args)
  const { stdout } = await run(binary, ['--dev', '--no-telemetry', '--ephemeral', '--no-review',
    '--output-format', 'text', '--prompt=Send the Bridge fixture message.'], options)
  assert.equal(stdout.trim(), marker)
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].sender, 'atomcode')
  assert.equal(inbox[0].body, marker)
  assert.ok(receipt?.includes(inbox[0].id), 'The model did not receive the persisted message ID')
  console.log('PASS AtomCode discovered Bridge MCP, dispatched a message, and received its durable ID')
} finally {
  fixture.closeAllConnections()
  fixture.close()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
