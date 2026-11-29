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
if (!binary || !isAbsolute(binary)) {
  throw new Error('Usage: node scripts/verify-snow-worker.mjs <absolute Snow executable>')
}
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
let bridge
const model = createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end()
  let body = ''
  for await (const chunk of req) body += chunk
  observed ||= body.includes(marker)
  res.setHeader('content-type', 'text/event-stream')
  for (const [delta, finish_reason] of [[{ role: 'assistant', content: marker }, null], [{}, 'stop']]) {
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
  console.log('PASS Snow ACP Worker persisted the local model reply')
} finally {
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
