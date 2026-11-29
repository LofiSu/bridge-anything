import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../src/core/bridge.ts'
import { runNext } from '../src/tasks/runner.ts'

test('Grok App Worker starts an isolated session and waits for the assistant result', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-grok-app-test-'))
  const credentials = join(directory, 'session-api.json')
  const requests: Array<{ url?: string, method?: string, authorization?: string, body?: unknown }> = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({ url: req.url, method: req.method, authorization: req.headers.authorization,
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined })
    res.setHeader('content-type', 'application/json')
    const reply = requests.length === 1 ? { ok: true, status: 'turn_started', sessionId: 'fixture' }
      : requests.length === 2 ? { status: 'running' } : { status: 'idle', lastAssistantMessage: 'desktop result' }
    res.end(JSON.stringify(reply))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  writeFileSync(credentials, JSON.stringify({ url: `http://127.0.0.1:${address.port}`, token: 'fixture' }), { mode: 0o600 })
  const bridge = new Bridge(':memory:', { peer: ['smoke'], 'grok-app': ['smoke'] }, ['grok-app'])
  try {
    const targets = new Map([['grok-app', {
      command: process.execPath,
      args: [fileURLToPath(new URL('../src/adapters/grok-app-worker.ts', import.meta.url))],
      cwd: directory,
      timeoutMs: 5000,
      env: { GROK_APP_SESSION_API_FILE: credentials, GROK_APP_PROJECT_PATH: directory },
    }]])
    const task = bridge.delegate('peer', 'smoke', 'grok-app', 'literal task', 'fixture')
    assert.equal(await runNext(bridge.tasks, targets), true)
    const result = bridge.taskStatus('peer', task.id)
    assert.equal(result.status, 'succeeded')
    assert.equal(result.result, 'desktop result')
    assert.deepEqual(requests.map(({ method, url }) => [method, url]), [
      ['POST', '/v1/sessions'], ['GET', '/v1/sessions/fixture'], ['GET', '/v1/sessions/fixture'],
    ])
    assert.ok(requests.every(request => request.authorization === 'Bearer fixture'))
    const { stdout } = await promisify(execFile)(process.execPath, [
      fileURLToPath(new URL('../src/adapters/grok-app-worker.ts', import.meta.url)), '--read-session', 'fixture',
    ], { env: { GROK_APP_SESSION_API_FILE: credentials }, timeout: 5000 })
    assert.equal(stdout, 'desktop result')
    assert.deepEqual(requests.slice(3).map(({ method, url }) => [method, url]), [
      ['GET', '/v1/sessions/fixture'],
    ])
    const { idempotencyKey, ...payload } = requests[0].body as Record<string, unknown>
    assert.equal(typeof idempotencyKey, 'string')
    assert.deepEqual(payload, { projectPath: directory, source: 'bridge-anything', prompt: 'literal task' })
  } finally {
    bridge.close()
    server.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('Worker restart recovers a saved Grok App session without submitting another turn', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-grok-recovery-'))
  const config = join(directory, 'bridge.json')
  const credentials = join(directory, 'session-api.json')
  const database = join(directory, 'bridge.sqlite')
  const grants = { peer: ['smoke'], 'grok-app': ['smoke'] }
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  const adapter = fileURLToPath(new URL('../src/adapters/grok-app-worker.ts', import.meta.url))
  let posts = 0
  let finished = false
  const server = createServer((req, res) => {
    req.resume()
    res.setHeader('content-type', 'application/json')
    if (req.method === 'POST') {
      posts++
      res.end(JSON.stringify({ ok: true, status: 'turn_started', sessionId: 'fixture' }))
    } else {
      res.end(JSON.stringify(finished
        ? { status: 'idle', lastAssistantMessage: 'recovered result' }
        : { status: 'running' }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  writeFileSync(credentials, JSON.stringify({ url: 'http://127.0.0.1:' + address.port, token: 'fixture' }))
  const env = { GROK_APP_SESSION_API_FILE: credentials, GROK_APP_PROJECT_PATH: directory }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { 'grok-app': {
    command: process.execPath, args: [adapter], recoveryArgs: [adapter, '--read-session'],
    cwd: directory, timeoutMs: 5000, inheritEnv: Object.keys(env),
  } } }))
  const bridge = new Bridge(database, grants, ['grok-app'])
  try {
    const task = bridge.delegate('peer', 'smoke', 'grok-app', 'literal recovery task', 'recover')
    const run = promisify(execFile)
    const args = [cli, 'worker', config, '--once']
    const worker = run(process.execPath, args, { env, timeout: 6000 })
    const exited = worker.catch(() => {})
    try {
      for (let n = 0; n < 80 && !bridge.tasks.recoverable().length; n++) {
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      assert.equal(bridge.tasks.recoverable()[0]?.handle, 'fixture')
      assert.equal(bridge.taskStatus('peer', task.id).status, 'running')
    } finally {
      worker.child.kill('SIGKILL')
      await exited
    }
    finished = true
    await run(process.execPath, args, { env, timeout: 6000 })
    assert.equal(bridge.taskStatus('peer', task.id).status, 'succeeded')
    assert.equal(bridge.taskStatus('peer', task.id).result, 'recovered result')
    assert.equal(posts, 1)
  } finally {
    bridge.close()
    server.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
