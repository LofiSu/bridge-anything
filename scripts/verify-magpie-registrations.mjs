import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [magpie] = process.argv.slice(2)
if (!magpie || !isAbsolute(magpie)) {
  throw new Error('Usage: node scripts/verify-magpie-registrations.mjs <absolute-magpie-bin>')
}
const inventory = JSON.parse(readFileSync(new URL('../docs/inventory/magpie-agents.json', import.meta.url), 'utf8'))
const agents = inventory.libraryMcpTargets.literalIds
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const home = mkdtempSync(join(tmpdir(), 'bridge-magpie-registrations-'))
const config = join(home, 'bridge.json')
try {
  const env = {
    HOME: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_STATE_HOME: home, PATH: process.env.PATH,
  }
  const run = (...args) => execFileSync(magpie, args, { cwd: home, env, encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] })
  const grants = Object.fromEntries(agents.map(agent => [agent, ['smoke']]))
  writeFileSync(config, JSON.stringify({ database: 'bridge.sqlite', grants }))
  const plan = JSON.parse(execFileSync(process.execPath, [
    cli, 'magpie-plan', config, ...agents.map(agent => agent + '=' + agent),
  ], { encoding: 'utf8', timeout: 15_000 }))
  assert.equal(plan.length, agents.length)
  const registeredAgents = []
  const unavailable = []
  for (const { agent, argv } of plan) {
    try {
      run(...argv.slice(1))
    } catch (error) {
      const stderr = error.stderr ?? ''
      if (stderr.includes('unknown agent "' + agent + '"')) unavailable.push({ agent, reason: 'unknown agent' })
      else if (stderr.includes('has no user-wide place for MCP servers')) unavailable.push({ agent, reason: 'no user-wide MCP mapping' })
      else if (stderr.includes("isn't installed here")) unavailable.push({ agent, reason: 'client not installed' })
      else throw error
      continue
    }
    const registered = JSON.parse(run('library', 'mcp', 'show', argv[4]))
    assert.deepEqual(registered.agents, [agent])
    assert.equal(registered.transport, 'stdio')
    assert.equal(registered.local, true)
    assert.equal(registered.command, process.execPath)
    assert.deepEqual(registered.args, [cli, 'mcp', config, agent])
    registeredAgents.push(agent)
  }
  console.log(JSON.stringify({
    version: run('--version').trim(), registrations: registeredAgents, unavailable,
  }))
  if (unavailable.length) process.exitCode = 1
} finally {
  rmSync(home, { recursive: true, force: true })
}
