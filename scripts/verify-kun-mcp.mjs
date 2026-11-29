import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [entry] = process.argv.slice(2)
assert.ok(entry && isAbsolute(entry), 'Pass the absolute Kun CLI module path')
const dir = mkdtempSync(join(tmpdir(), 'bridge-kun-'))
const workspace = join(dir, 'workspace')
const data = join(dir, 'data')
const config = join(dir, 'bridge.json')
const kunConfig = join(dir, 'kun.json')
const database = join(dir, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { kun: ['smoke'], peer: ['smoke'] }
const run = promisify(execFile)
const args = [entry, 'exec', '--config', kunConfig, '--data-dir', data, '--workspace', workspace]
const options = { cwd: workspace, env: { HOME: dir, PATH: process.env.PATH }, timeout: 30_000 }

const prompt = 'Perform the Bridge Kun acceptance task'
const answer = 'Kun completed the Bridge task'
let requested = false
const model = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    return response.writeHead(404).end()
  }
  let input = ''
  for await (const part of request) input += part
  requested ||= input.includes(prompt)
  const metadata = { id: 'fixture', created: 1, model: 'deepseek-v4-pro' }
  const message = { role: 'assistant', content: answer }
  const usage = { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 }
  if (!JSON.parse(input).stream) {
    return response.setHeader('content-type', 'application/json').end(JSON.stringify({
      ...metadata, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: 'stop' }], usage,
    }))
  }
  response.setHeader('content-type', 'text/event-stream')
  for (const [delta, finish_reason] of [[message, null], [{}, 'stop']]) {
    response.write('data: ' + JSON.stringify({
      ...metadata, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason ? { usage } : {}),
    }) + '\n\n')
  }
  response.end('data: [DONE]\n\n')
})

try {
  mkdirSync(workspace)
  mkdirSync(data)
  writeFileSync(config, JSON.stringify({ database, grants }), { mode: 0o600 })
  writeFileSync(kunConfig, JSON.stringify({
    capabilities: { mcp: { enabled: true, servers: { bridge: {
      enabled: true, transport: 'stdio', command: process.execPath, cwd: workspace,
      args: [cli, 'mcp', config, 'kun'], trustScope: 'user',
    } } } },
  }), { mode: 0o600 })
  const { stdout: listed } = await run(process.execPath, [...args, '--list-tools', '--json'], options)
  const name = JSON.stringify(JSON.parse(listed)).match(/"([^"]*bridge[^"]*send_message)"/)?.[1]
  assert.ok(name, 'Kun did not discover the Bridge send tool')
  const body = 'Kun native MCP delivery'
  const { stdout } = await run(process.execPath, [...args, name, '--args',
    JSON.stringify({ project: 'smoke', recipient: 'peer', body, key: 'native-kun' }), '--json'], options)
  const bridge = new Bridge(database, grants)
  try {
    const inbox = bridge.inbox('peer', 'smoke')
    assert.equal(inbox.length, 1, stdout)
    assert.equal(inbox[0].sender, 'kun')
    assert.equal(inbox[0].body, body)
    assert.ok(stdout.includes(inbox[0].id), 'Kun must return the persisted message ID')
  } finally {
    bridge.close()
  }
  console.log('PASS Native Kun discovered, called and received the receipt of a Bridge MCP send')
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  const endpoint = 'http://127.0.0.1:' + model.address().port + '/v1'
  writeFileSync(config, JSON.stringify({ database, grants, commands: { kun: {
    command: process.execPath,
    args: [entry, 'run', '--config', kunConfig, '--data-dir', data, '--workspace', workspace,
      '--api-key', 'fixture', '--base-url', endpoint, '--model', 'deepseek-v4-pro', '--sandbox-mode', 'read-only', '--'],
    promptMode: 'argument', cwd: workspace, timeoutMs: 25_000, inheritEnv: Object.keys(options.env),
  } } }), { mode: 0o600 })
  const worker = new Bridge(database, grants, ['kun'])
  let id
  try {
    id = worker.delegate('peer', 'smoke', 'kun', prompt, 'native-worker').id
  } finally {
    worker.close()
  }
  await run(process.execPath, [cli, 'worker', config, '--once'], options)
  const reopened = new Bridge(database, grants, ['kun'])
  try {
    const result = reopened.taskStatus('peer', id)
    assert.ok(requested, JSON.stringify(result))
    assert.equal(result.status, 'succeeded', JSON.stringify(result))
    assert.ok(result.result?.includes(answer), JSON.stringify(result))
  } finally {
    reopened.close()
  }
  console.log('PASS Native Kun completed a delegated turn and Bridge persisted its answer')
} finally {
  model.closeAllConnections()
  model.close()
  rmSync(dir, { recursive: true, force: true })
}
