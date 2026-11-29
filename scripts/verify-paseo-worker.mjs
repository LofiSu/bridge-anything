import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../dist/core/bridge.js'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, isAbsolute } from 'node:path'
const run = promisify(execFile)
const home = mkdtempSync(join(tmpdir(), 'bridge-paseo-model-'))
const [binary, claude] = process.argv.slice(2)
assert.ok(binary && claude && isAbsolute(binary) && isAbsolute(claude), 'Pass absolute Paseo and Claude CLI paths')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const adapter = fileURLToPath(new URL('../dist/adapters/paseo-worker.js', import.meta.url))
let sawPrompt = false
const receipts = new Map()
const toolName = 'mcp__bridge__send_message'
const toolInput = { project: 'smoke', recipient: 'requester', body: 'Paseo native MCP', key: 'native-send' }
const model = createServer(async (request, response) => {
  if (request.method !== 'POST' || !request.url?.startsWith('/v1/messages')) {
    return response.writeHead(404).end()
  }
  let body = ''
  for await (const chunk of request) body += chunk
  const payload = JSON.parse(body)
  sawPrompt ||= body.includes('return PASEO_OK')
  const receive = body.includes('Read the Bridge reply and return PASEO_OK')
  const name = receive ? 'mcp__bridge__inbox_list' : toolName
  const input = receive ? { project: 'smoke' } : toolInput
  const previous = payload.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
    .find(block => block.type === 'tool_result' && block.tool_use_id === 'toolu_bridge_send')
  if (previous) receipts.set(name, JSON.stringify(previous.content))
  const send = !previous && payload.tools?.some(tool => tool.name === name)
  const content = send
    ? { type: 'tool_use', id: 'toolu_bridge_send', name, input }
    : { type: 'text', text: JSON.stringify({ reply: 'PASEO_OK' }) }
  const stopReason = send ? 'tool_use' : 'end_turn'
  const usage = { input_tokens: 10, output_tokens: 10 }
  const message = {
    id: 'msg_bridge', type: 'message', role: 'assistant', model: payload.model,
    content: [], stop_reason: null, stop_sequence: null, usage,
  }
  if (!payload.stream) {
    return response.setHeader('content-type', 'application/json')
      .end(JSON.stringify({ ...message, content: [content], stop_reason: stopReason }))
  }
  response.setHeader('content-type', 'text/event-stream')
  const event = (type, data) => {
    response.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  }
  event('message_start', { message })
  event('content_block_start', { index: 0, content_block: send ? { ...content, input: {} } : { ...content, text: '' } })
  event('content_block_delta', { index: 0, delta: send ? { type: 'input_json_delta', partial_json: JSON.stringify(input) }
      : { type: 'text_delta', text: content.text } })
  event('content_block_stop', { index: 0 })
  event('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage })
  event('message_stop', {})
  response.end()
})
await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
const env = {
  HOME: home, PASEO_HOME: join(home, 'paseo'),
  PATH: [dirname(process.execPath), dirname(claude), '/usr/bin', '/bin'].join(':'),
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + model.address().port,
  ANTHROPIC_API_KEY: 'bridge-fixture', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ENABLE_TOOL_SEARCH: 'false',
}
const call = (...args) => run(binary, args, { cwd: home, env, timeout: 40_000 })
try {
  await call('daemon', 'config', 'set', 'daemon.listen', '127.0.0.1:0')
  const database = join(home, 'bridge.sqlite')
  const config = join(home, 'bridge.json')
  const grants = { requester: ['smoke'], paseo: ['smoke'] }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { paseo: {
    command: process.execPath, args: [adapter, binary, 'claude'], cwd: home,
    timeoutMs: 45_000, promptMode: 'argument', inheritEnv: ['HOME', 'PATH', 'PASEO_HOME'],
  } } }), { mode: 0o600 })
  writeFileSync(join(home, '.claude.json'), JSON.stringify({
    mcpServers: { bridge: { command: process.execPath, args: [cli, 'mcp', config, 'paseo'] } },
  }), { mode: 0o600 })
  mkdirSync(join(home, '.claude'))
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({
    permissions: { allow: [toolName, 'mcp__bridge__inbox_list'] },
  }), { mode: 0o600 })
  await call('daemon', 'start', '--timeout', '20')
  const bridge = new Bridge(database, grants, ['paseo'])
  try {
    const delegate = async (prompt, key) => {
      const task = bridge.delegate('requester', 'smoke', 'paseo', prompt, key)
      await run(process.execPath, [cli, 'worker', config, '--once'], { cwd: home, env, timeout: 50_000 })
      const result = bridge.taskStatus('requester', task.id)
      assert.equal(result.status, 'succeeded', result.result)
      assert.equal(result.result, 'PASEO_OK')
    }
    await delegate('Send a Bridge message and return PASEO_OK', 'native-paseo-send')
    assert.ok(sawPrompt)
    const [message] = bridge.inbox('requester', 'smoke')
    assert.equal(message?.sender, 'paseo', receipts.get(toolName))
    assert.equal(message.body, toolInput.body)
    assert.ok(receipts.get(toolName)?.includes(message.id))
    const reply = bridge.reply('requester', message.id, 'Bridge reply to Paseo', 'native-reply')
    await delegate('Read the Bridge reply and return PASEO_OK', 'native-paseo-read')
    const inboxReceipt = receipts.get('mcp__bridge__inbox_list')
    assert.ok(inboxReceipt?.includes(reply.id) && inboxReceipt.includes(message.conversation), inboxReceipt)
    console.log('PASS Paseo native daemon and Claude Code completed the Bridge delegations and MCP round trip')
  } finally {
    bridge.close()
  }
} finally {
  try {
    await call('daemon', 'stop')
  } finally {
    model.close()
    rmSync(home, { recursive: true, force: true })
  }
}
