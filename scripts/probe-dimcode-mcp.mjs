import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(import.meta.url)
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))

if (process.argv[2] === '--relay') {
  const [config, log] = process.argv.slice(3)
  const child = spawn(process.execPath, [cli, 'mcp', config, 'dim'], { stdio: ['pipe', 'pipe', 'ignore'] })
  const relay = (input, output, side) => {
    output.on('error', error => { if (error.code !== 'EPIPE') throw error })
    createInterface({ input }).on('line', line => {
      const message = JSON.parse(line)
      appendFileSync(log, JSON.stringify({
        side, id: message.id, method: message.method,
        version: message.params?.protocolVersion ?? message.result?.protocolVersion,
        toolCount: message.result?.tools?.length,
      }) + '\n')
      output.write(line + '\n')
    }).on('close', () => output.end())
  }
  relay(process.stdin, child.stdin, 'request')
  relay(child.stdout, process.stdout, 'response')
} else {
  const [dim] = process.argv.slice(2)
  if (!dim || !isAbsolute(dim)) throw new Error('Usage: node scripts/probe-dimcode-mcp.mjs <absolute dim executable>')
  const directory = mkdtempSync(join(tmpdir(), 'bridge-dim-probe-'))
  try {
    const home = join(directory, 'home')
    const config = join(directory, 'bridge.json')
    const log = join(directory, 'mcp.jsonl')
    mkdirSync(home)
    writeFileSync(config, JSON.stringify({ database: 'bridge.sqlite', grants: { dim: ['smoke'] } }))
    writeFileSync(log, '')
    const run = (...args) => execFileSync(dim, args, {
      cwd: directory, env: { PATH: process.env.PATH, HOME: home },
      encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const version = run('--version').trim()
    run('mcp', 'add', 'bridge', '--', process.execPath, script, '--relay', config, log)
    const reported = JSON.parse(run('mcp', 'test', 'bridge', '--json'))
    const frames = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const listRequests = frames.filter(frame => frame.side === 'request' && frame.method === 'tools/list')
    const reply = frames.findLast(frame => frame.side === 'response' && frame.toolCount !== undefined &&
      listRequests.some(request => request.id === frame.id))
    assert.ok(reply, 'Bridge did not return a tools/list response')
    assert.ok(Array.isArray(reported.tools), 'DimCode did not report a tool list')
    console.log(JSON.stringify({
      version, handshakeVersion: frames.find(frame => frame.side === 'response' && frame.version)?.version,
      bridgeTools: reply.toolCount, dimCodeTools: reported.tools.length,
    }))
    if (reported.success !== true || reported.tools.length !== reply.toolCount) process.exitCode = 1
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
