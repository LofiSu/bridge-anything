import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../src/core/bridge.ts'

const [agent, binary] = process.argv.slice(2)
if (!['kimi', 'goose'].includes(agent) || !binary || !isAbsolute(binary)) {
  throw new Error('Usage: node scripts/verify-native-acp.mjs <kimi|goose> <absolute-agent-bin>')
}
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))

const directory = mkdtempSync(join(tmpdir(), 'bridge-native-acp-'))
const profile = join(directory, 'profile')
mkdirSync(profile)
const prompt = 'Reply BRIDGE_ACP_OK'
let promptObserved = false
let requests = 0
const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      object: 'list', data: [{ id: 'gpt-4o-mini', object: 'model', created: 1700000000, owned_by: 'fixture' }],
    }))
    return
  }
  req.setEncoding('utf8')
  let body = ''
  for await (const chunk of req) body += chunk
  if (!req.url?.endsWith('/chat/completions')) {
    res.writeHead(404).end()
    return
  }
  requests++
  promptObserved ||= body.includes(prompt)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const [delta, finish_reason] of [[{ role: 'assistant', content: 'BRIDGE_ACP_OK' }, null], [{}, 'stop']]) {
    res.write('data: ' + JSON.stringify({
      id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1700000000, model: 'gpt-4o-mini',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
})
let bridge
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1'
  if (agent === 'kimi') writeFileSync(join(profile, 'config.toml'), `default_model = "bridge-fixture"
[providers.fixture]
type = "openai"
base_url = "${endpoint}"
api_key = "fixture"
[models.bridge-fixture]
provider = "fixture"
model = "gpt-4o-mini"
max_context_size = 16000
`)
  const env = agent === 'kimi'
    ? { KIMI_CODE_HOME: profile, KIMI_CLI_NO_AUTO_UPDATE: '1' }
    : {
        GOOSE_PATH_ROOT: profile,
        GOOSE_PROVIDER: 'openai',
        GOOSE_MODEL: 'gpt-4o-mini',
        OPENAI_API_KEY: 'fixture',
        OPENAI_HOST: new URL(endpoint).origin,
        NO_PROXY: '127.0.0.1,localhost',
      }
  const database = join(directory, 'bridge.sqlite')
  const config = join(directory, 'bridge.json')
  const grants = { peer: ['smoke'], [agent]: ['smoke'] }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { [agent]: {
    command: binary, args: ['acp'], cwd: directory,
    timeoutMs: 18000, promptMode: 'acp', inheritEnv: ['HOME', 'PATH', ...Object.keys(env)],
  } } }))
  bridge = new Bridge(database, grants, [agent])
  const job = bridge.delegate('peer', 'smoke', agent, prompt, 'native')
  await promisify(execFile)(process.execPath, [cli, 'worker', config, '--once'], {
    env: { ...process.env, ...env }, timeout: 21000,
  })
  const finished = bridge.taskStatus('peer', job.id)
  if (finished.status !== 'succeeded') console.error(finished.result)

  console.log(JSON.stringify({ agent, requests, status: finished.status, matched: finished.result?.trim() === 'BRIDGE_ACP_OK' }))
  assert.ok(promptObserved, 'the native client must forward the test prompt')
  assert.equal(finished.status, 'succeeded')
  assert.equal(finished.result?.trim(), 'BRIDGE_ACP_OK')
} finally {
  bridge?.close()
  server.close()
  rmSync(directory, { recursive: true, force: true })
}
