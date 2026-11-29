import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'
import { startHttp } from '../dist/mcp/http.js'

const [shelley] = process.argv.slice(2)
if (!shelley || !isAbsolute(shelley) || !existsSync(shelley)) {
  throw new Error('Usage: node scripts/verify-shelley.mjs <absolute Shelley executable>')
}
const run = promisify(execFile)
const directory = mkdtempSync('/tmp/bridge-shelley-')
const socket = join(directory, 's.sock')
const project = join(directory, 'project')
const config = join(directory, 'bridge.json')
const database = join(directory, 'bridge.sqlite')
const grants = { shelley: ['smoke'], peer: ['smoke'] }
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const worker = fileURLToPath(new URL('../dist/adapters/shelley-worker.js', import.meta.url))
const env = { PATH: process.env.PATH, HOME: directory, NO_PROXY: '127.0.0.1,localhost' }
const token = randomBytes(32).toString('base64url')
const marker = randomUUID()
let server, exited, bridge, http
let serverOutput = ''

try {
  mkdirSync(project)
  server = spawn(shelley, ['-predictable-only', '-db', join(directory, 's.sqlite'),
    'serve', '-listen-unix', socket], { env, cwd: project, stdio: ['ignore', 'pipe', 'pipe'] })
  exited = new Promise(resolve => {
    server.once('error', error => { serverOutput += error.message; resolve() })
    server.once('close', resolve)
  })
  for (const stream of [server.stdout, server.stderr]) {
    stream.on('data', chunk => { serverOutput = (serverOutput + chunk).slice(-4096) })
  }
  for (let attempt = 0; attempt < 100 && !existsSync(socket) && server.exitCode === null; attempt++) {
    await delay(50)
  }
  assert.ok(existsSync(socket), `Shelley socket unavailable: ${serverOutput}`)

  writeFileSync(config, JSON.stringify({ database, grants, commands: { shelley: {
    command: process.execPath, args: [worker, shelley, socket], cwd: project,
    timeoutMs: 15_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['shelley'])
  const task = bridge.delegate('peer', 'smoke', 'shelley', marker, 'worker')
  await run(process.execPath, [cli, 'worker', config, '--once'], { env, cwd: project, timeout: 20_000 })
  const result = bridge.taskStatus('peer', task.id)
  assert.equal(result.status, 'succeeded', result.result)
  assert.match(result.result, /edit predictable\.go to add a response/)

  http = await startHttp(bridge, new Map([[token, 'shelley']]), 0)
  const mcp = (...args) => run(shelley, ['mcp', '-url', `unix://${socket}`, ...args],
    { env, cwd: project, timeout: 15_000 })
  await mcp('add', 'bridge', '-H', `Authorization: Bearer ${token}`, `http://127.0.0.1:${http.port}/mcp`)
  const { stdout } = await mcp('call', 'bridge.send_message', 'project=smoke',
    'recipient=peer', `body=${marker}`, 'key=native', '-json')
  const receipt = JSON.parse(stdout)
  const inbox = bridge.inbox('peer', 'smoke')
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].sender, 'shelley')
  assert.equal(inbox[0].body, marker)
  assert.equal(receipt.structuredContent.id, inbox[0].id)
  console.log('PASS Shelley Worker persisted the predictable reply and native HTTP MCP returned the durable message ID')
} finally {
  if (server && server.exitCode === null && server.signalCode === null) server.kill('SIGKILL')
  await exited
  await http?.close()
  bridge?.close()
  rmSync(directory, { recursive: true, force: true })
}
