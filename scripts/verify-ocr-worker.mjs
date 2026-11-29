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

const [binary] = process.argv.slice(2)
if (!binary || !isAbsolute(binary)) throw new Error('Usage: node scripts/verify-ocr-worker.mjs <absolute OCR executable>')

const run = promisify(execFile)
const directory = mkdtempSync(join(tmpdir(), 'bridge-ocr-worker-'))
const project = join(directory, 'project')
const config = join(directory, 'bridge.json')
const database = join(directory, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { peer: ['smoke'], ocr: ['smoke'] }
const background = '--bridge-fixture-' + randomUUID()
const env = { HOME: directory, XDG_CONFIG_HOME: directory, PATH: process.env.PATH, TERM: 'dumb' }
const options = { cwd: project, env, timeout: 20_000 }
let observed = false
let bridge
const model = createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end()
  let body = ''
  for await (const chunk of req) body += chunk
  const request = JSON.parse(body)
  if (request.stream || !request.tools?.some(tool => tool.function?.name === 'task_done')) {
    return res.writeHead(400).end('Expected an OCR non-streaming review request with task_done')
  }
  observed ||= request.messages.some(message => JSON.stringify(message.content).includes(background))
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({
    id: 'fixture', model: 'fixture', object: 'chat.completion',
    choices: [{ index: 0, finish_reason: 'tool_calls', message: {
      role: 'assistant', content: null, tool_calls: [{ id: 'done', type: 'function',
        function: { name: 'task_done', arguments: JSON.stringify({ state: 'DONE' }) } }],
    } }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  }))
})

try {
  mkdirSync(project)
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  await run('git', ['init', '-q'], options)
  writeFileSync(join(project, 'sample.ts'), 'export const value = 1\n')
  await run('git', ['add', 'sample.ts'], options)
  await run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture'], options)
  writeFileSync(join(project, 'sample.ts'), 'export const value = 2\n')
  const provider = {
    url: 'http://127.0.0.1:' + model.address().port + '/v1',
    protocol: 'openai', model: 'fixture', api_key: 'fixture',
  }
  for (const [key, value] of Object.entries(provider)) {
    await run(binary, ['config', 'set', 'custom_providers.fixture.' + key, value], options)
  }
  await run(binary, ['config', 'set', 'provider', 'fixture'], options)
  writeFileSync(config, JSON.stringify({ database, grants, commands: { ocr: {
    command: binary, preset: 'ocr', cwd: project, timeoutMs: 15_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['ocr'])
  const { id } = bridge.delegate('peer', 'smoke', 'ocr', background, 'native')
  bridge.close()
  bridge = undefined
  await run(process.execPath, [cli, 'worker', config, '--once'], options)
  bridge = new Bridge(database, grants, ['ocr'])
  const result = bridge.taskStatus('peer', id)
  assert.equal(result.status, 'succeeded', result.result)
  const report = JSON.parse(result.result)
  assert.equal(report.status, 'complete')
  assert.equal(report.summary.files_reviewed, 1)
  assert.ok(observed, 'OCR did not forward the exact delegated background')
  console.log('PASS OCR completed the native review and Bridge persisted the JSON report')
} finally {
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
