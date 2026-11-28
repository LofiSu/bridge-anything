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

const kimi = process.argv[2]
if (!kimi || !isAbsolute(kimi)) throw new Error('Usage: node scripts/verify-kimi-acp.mjs <absolute-kimi-bin>')
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))

const directory = mkdtempSync(join(tmpdir(), 'bridge-kimi-acp-'))
const profile = join(directory, 'profile')
mkdirSync(profile)
let requests = 0
const server = createServer(async (req, res) => {
  for await (const _chunk of req) {}
  if (!req.url?.endsWith('/chat/completions')) {
    res.writeHead(404).end()
    return
  }
  requests++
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
  writeFileSync(join(profile, 'config.toml'), `default_model = "bridge-fixture"
[providers.fixture]
type = "openai"
base_url = "${endpoint}"
api_key = "fixture"
[models.bridge-fixture]
provider = "fixture"
model = "gpt-4o-mini"
max_context_size = 16000
`)
  const database = join(directory, 'bridge.sqlite')
  const config = join(directory, 'bridge.json')
  const grants = { peer: ['smoke'], kimi: ['smoke'] }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { kimi: {
    command: kimi, args: ['acp'], cwd: directory,
    timeoutMs: 18000, promptMode: 'acp', inheritEnv: ['HOME', 'PATH', 'KIMI_CODE_HOME', 'KIMI_CLI_NO_AUTO_UPDATE'],
  } } }))
  bridge = new Bridge(database, grants, ['kimi'])
  const job = bridge.delegate('peer', 'smoke', 'kimi', 'Reply BRIDGE_ACP_OK', 'native')
  await promisify(execFile)(process.execPath, [cli, 'worker', config, '--once'], {
    env: { ...process.env, KIMI_CODE_HOME: profile, KIMI_CLI_NO_AUTO_UPDATE: '1' }, timeout: 21000,
  })
  const finished = bridge.taskStatus('peer', job.id)
  assert.equal(requests, 1)
  console.log(JSON.stringify({ requests, status: finished.status, matched: finished.result?.trim() === 'BRIDGE_ACP_OK' }))
  assert.equal(finished.status, 'succeeded')
  assert.equal(finished.result?.trim(), 'BRIDGE_ACP_OK')
} finally {
  bridge?.close()
  server.close()
  rmSync(directory, { recursive: true, force: true })
}
