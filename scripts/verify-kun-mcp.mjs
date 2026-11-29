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
const modelRoutes = new Set()
const model = createServer(async (request, response) => {
  modelRoutes.add(request.method + ' ' + request.url)
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    return response.writeHead(404).end()
  }
  let input = ''
  for await (const part of request) input += part
  requested ||= input.includes(prompt)
  const metadata = { id: 'fixture', created: 1, model: 'mock-model' }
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
  const names = JSON.stringify(JSON.parse(listed))
  assert.match(names, /"mcp_bridge_send_message"/)
  assert.match(names, /"mcp_bridge_inbox_list"/)
  await assert.rejects(run(process.execPath, [...args, 'mcp_bridge_inbox_list', '--args',
    JSON.stringify({ project: 'smoke' }), '--json'], options), error => {
    const result = JSON.parse(error.stdout)
    assert.equal(result.toolName, 'mcp_bridge_inbox_list')
    assert.equal(result.output.code, 'approval_denied')
    return true
  })
  console.log('PASS Native Kun discovered Bridge tools and enforced interactive approval')
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  const endpoint = 'http://127.0.0.1:' + model.address().port + '/v1'
  // The discovery command starts an embedded runtime without model credentials.
  // Use a fresh registry so it cannot shadow the delegated run's model settings.
  const workerData = join(dir, 'worker-data')
  mkdirSync(workerData)
  const runArgs = [entry, 'run', '--config', kunConfig, '--data-dir', workerData, '--workspace', workspace,
    '--api-key', 'fixture', '--base-url', endpoint, '--model', 'mock-model', '--sandbox-mode', 'read-only', '--prompt-file', '-']
  writeFileSync(config, JSON.stringify({ database, grants, commands: { kun: {
    command: process.execPath,
    args: runArgs,
    promptMode: 'stdin', cwd: workspace, timeoutMs: 25_000, inheritEnv: Object.keys(options.env),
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
    if (result.status !== 'succeeded') {
      const direct = run(process.execPath, [...runArgs, '--jsonl'], options)
      direct.child.stdin.end(prompt)
      await direct.catch(error => console.error(JSON.stringify({
        modelRoutes: [...modelRoutes], stderr: error.stderr?.slice(-4000), stdout: error.stdout?.slice(-4000),
      })))
    }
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
