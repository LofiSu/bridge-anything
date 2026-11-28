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

const [muse] = process.argv.slice(2)
if (!muse || !isAbsolute(muse)) {
  throw new Error('Usage: node scripts/verify-muse-mcp.mjs <absolute Muse Code executable>')
}
const run = promisify(execFile)
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'bridge-muse-mcp-'))
const workspace = join(directory, 'workspace')
const settings = join(directory, 'config', 'muse')
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const grants = { muse: ['smoke'], peer: ['smoke'] }
const outgoing = { project: 'smoke', recipient: 'peer', body: randomUUID(), key: 'muse-fixture' }
const model = 'muse-spark-1.2'
const replyBody = randomUUID()
function toolCall(name, args) {
  return {
    id: 'fc_' + name, type: 'function_call', call_id: 'call_' + name,
    name: 'mcp__bridge.' + name, arguments: JSON.stringify(args), status: 'completed',
  }
}
const sendCall = toolCall('send_message', outgoing)
const inboxCall = toolCall('inbox_list', { project: 'smoke' })
let replyCall
const part = { type: 'output_text', text: 'MUSE_FIXTURE_DONE', annotations: [] }
const message = { id: 'msg_bridge', type: 'message', role: 'assistant', status: 'completed', content: [part] }
const toolOutputs = new Map()

const fixture = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/muse-code/models') {
    const metadata = { 'muse-code': {
      name: 'Bridge fixture', family: 'fixture', is_hidden: false, attachment: false,
      reasoning: false, temperature: false, tool_call: true, modalities: { input: ['text'], output: ['text'] },
      options: { include: [] }, variants: {}, limit: { context: 128000, output: 32000 },
    } }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model', created: 0, owned_by: 'fixture', metadata }] }))
    return
  }
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const request = JSON.parse(Buffer.concat(chunks).toString())
  for (const entry of request.input ?? []) {
    if (entry.type === 'function_call_output') toolOutputs.set(entry.call_id, entry.output)
  }
  const namespace = request.tools?.find(tool => tool.type === 'namespace' && tool.name === 'mcp__bridge')
  if (!['send_message', 'inbox_list', 'reply'].every(name => namespace?.tools.some(tool => tool.name === name))) {
    res.writeHead(400).end('Required Bridge tools were absent from the model request')
    return
  }

  const call = [sendCall, inboxCall, replyCall].find(step => !toolOutputs.has(step.call_id))
  const item = call ?? message
  const response = {
    id: 'resp_' + item.id, object: 'response', created_at: 1, model,
    status: 'completed', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  }
  let sequence = 0
  const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`)
  res.setHeader('content-type', 'text/event-stream')
  event('response.created', { response: { ...response, status: 'in_progress', output: [] } })
  event('response.output_item.added', {
    output_index: 0, item: { ...item, status: 'in_progress', ...(call ? { arguments: '' } : { content: [] }) },
  })
  if (!call) {
    const location = { item_id: message.id, output_index: 0, content_index: 0 }
    event('response.content_part.added', { ...location, part: { ...part, text: '' } })
    event('response.output_text.delta', { ...location, delta: part.text, logprobs: [] })
    event('response.output_text.done', { ...location, text: part.text, logprobs: [] })
    event('response.content_part.done', { ...location, part })
  } else {
    const location = { item_id: call.id, output_index: 0 }
    event('response.function_call_arguments.delta', { ...location, delta: call.arguments })
    event('response.function_call_arguments.done', { ...location, arguments: call.arguments, name: call.name })
  }
  event('response.output_item.done', { output_index: 0, item })
  event('response.completed', { response: { ...response, output: [item] } })
  res.end()
})

let bridge
try {
  mkdirSync(workspace)
  mkdirSync(settings, { recursive: true })
  await run('git', ['init', '-q', workspace], { timeout: 5000 })
  fixture.listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  writeFileSync(join(settings, 'settings.json'), JSON.stringify({
    schema_version: 1, model,
    endpoint_transport: { base_url: `http://127.0.0.1:${fixture.address().port}/v1`, auth: 'none' },
  }))
  writeFileSync(config, JSON.stringify({ database, grants }), { mode: 0o600 })
  bridge = new Bridge(database, grants)
  const inbound = bridge.send('peer', 'smoke', 'muse', 'Please reply to this fixture', 'peer-fixture')
  replyCall = toolCall('reply', { id: inbound.id, body: replyBody, key: 'muse-reply' })
  const options = {
    cwd: workspace, timeout: 35_000,
    env: { PATH: process.env.PATH, XDG_CONFIG_HOME: join(directory, 'config'),
      XDG_DATA_HOME: join(directory, 'data'), XDG_CACHE_HOME: join(directory, 'cache') },
  }
  await run(muse, ['mcp', 'add', 'bridge', '--project', '--', process.execPath, cli, 'mcp', config, 'muse'], options)
  const completed = await run(muse, ['exec', '--preset', 'empty', '--max-model-steps', '4',
    '--trust-workspace', '--approval-mode', 'never', '--disable-write', '--disable-shell',
    '--disable-web-tools', '--disable-reminders', '--no-session-log', '--no-foreign-personal-context', '--',
    'Use Bridge MCP to send a message and reply to the waiting fixture.'], options)
  assert.equal(completed.stdout.trim(), part.text)
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 2)
  const sent = inbox.find(entry => entry.body === outgoing.body)
  const reply = inbox.find(entry => entry.body === replyBody)
  assert.equal(sent?.sender, 'muse')
  assert.equal(reply?.sender, 'muse')
  assert.equal(reply.conversation, inbound.conversation)
  for (const [call, id] of [[sendCall, sent.id], [inboxCall, inbound.id], [replyCall, reply.id]]) {
    assert.ok(JSON.stringify(toolOutputs.get(call.call_id))?.includes(id), `Missing persisted ID in ${call.name} output`)
  }
  console.log('PASS Muse Code sent, read and replied through native MCP with persisted message IDs')
} finally {
  fixture.close()
  fixture.closeAllConnections()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
