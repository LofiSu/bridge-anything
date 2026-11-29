import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { platform, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const [magpie, option, extra] = process.argv.slice(2)
const requestedPair = new Map([
  ['--claude-desktop', ['claude-desktop', 'workbuddy']],
  ['--pi-desktop', ['pi-desktop', 'workbuddy']],
  ['--zed', ['zed', 'workbuddy']],
  ['--antigravity', ['agy', 'antigravity']],
]).get(option)
const nativeAgent = { '--droid': 'droid', '--openclaw': 'openclaw' }[option]
if (!magpie || !isAbsolute(magpie) || (option !== undefined && !nativeAgent && !requestedPair) || extra !== undefined) {
  throw new Error('Usage: node scripts/verify-magpie-registrations.mjs <absolute-magpie-bin> [--droid|--openclaw|--claude-desktop|--pi-desktop|--zed|--antigravity]')
}
const inventory = JSON.parse(readFileSync(new URL('../docs/inventory/magpie-agents.json', import.meta.url), 'utf8'))
const agents = requestedPair ?? (nativeAgent ? [nativeAgent] : inventory.libraryMcpTargets.literalIds)
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const home = mkdtempSync(join(tmpdir(), 'bridge-magpie-registrations-'))
const config = join(home, 'bridge.json')
const claudeDesktopFile = {
    darwin: 'Library/Application Support/Claude/claude_desktop_config.json',
    win32: 'Claude/claude_desktop_config.json',
  }[platform()]
const piDesktopDir = join(home, '.agents')
const piDesktopFile = '.agents/servers/bridge-pi-desktop.json'
const zedFile = 'zed/settings.json'
const antigravityFile = '.gemini/config/mcp_config.json'
try {
  if (agents.includes('pi-desktop')) {
    mkdirSync(join(home, '.pi-desktop'))
    mkdirSync(join(piDesktopDir, 'servers'), { recursive: true })
  }
  if (agents.includes('zed')) mkdirSync(join(home, 'zed'))
  if (option === '--claude-desktop' && !claudeDesktopFile) throw new Error('Claude Desktop fixture requires macOS or Windows')
  if (agents.includes('agy') && agents.includes('antigravity')) {
    mkdirSync(dirname(join(home, antigravityFile)), { recursive: true })
  }
  if (agents.includes('claude-desktop') && claudeDesktopFile) mkdirSync(dirname(join(home, claudeDesktopFile)), { recursive: true })
  const env = {
    HOME: home, PI_DESKTOP_AGENTS_DIR: piDesktopDir, APPDATA: home, MAGPIE_ZED_CONFIG_DIR: join(home, 'zed'), XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_STATE_HOME: home, PATH: process.env.PATH,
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
  const unconfirmedApplications = []
  for (const { agent, argv } of plan) {
    let output
    try {
      output = run(...argv.slice(1))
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
    if (!output.split(/\r?\n/).some(line => line.includes('written into '))) {
      unconfirmedApplications.push({ agent, result: output.trim().split(/\r?\n/, 1)[0] })
    }
  }
  const routedPairs = []
  const pairs = [
    [['claude', '.claude.json'], ['workbuddy', '.workbuddy/mcp.json']],
    [['pi-desktop', piDesktopFile, null], ['workbuddy', '.workbuddy/mcp.json']],
    [['zed', zedFile, 'context_servers'], ['workbuddy', '.workbuddy/mcp.json']],
    [['agy', antigravityFile], ['antigravity', antigravityFile]],
  ]
  if (claudeDesktopFile) pairs.push([['claude-desktop', claudeDesktopFile], ['workbuddy', '.workbuddy/mcp.json']])
  for (const peers of pairs) {
    if (!peers.every(([agent]) => registeredAgents.includes(agent) &&
      !unconfirmedApplications.some(entry => entry.agent === agent))) continue
    const [[sender], [recipient]] = peers
    const clients = []
    try {
      for (const [agent, file, registry = 'mcpServers'] of peers) {
        const settings = JSON.parse(readFileSync(join(home, file), 'utf8'))
        const entry = registry === null ? settings : settings[registry]['bridge-' + agent]
        assert.equal(entry.command, process.execPath)
        assert.deepEqual(entry.args, [cli, 'mcp', config, agent])
        const client = new Client({ name: 'magpie-config-probe', version: '1' })
        clients.push(client)
        await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args }))
      }
      const [sendingClient, receivingClient] = clients
      const sent = await sendingClient.callTool({ name: 'send_message', arguments: {
        project: 'smoke', recipient, body: 'Magpie registration smoke', key: 'request',
      } })
      assert.equal(sent.isError, undefined)
      const request = sent.structuredContent
      assert.equal(request.sender, sender)
      const reply = await receivingClient.callTool({ name: 'reply', arguments: {
        id: request.id, body: 'Magpie reply smoke', key: 'reply-' + sender,
      } })
      assert.equal(reply.isError, undefined)
      assert.equal(reply.structuredContent.sender, recipient)
      assert.equal(reply.structuredContent.conversation, request.conversation)
      routedPairs.push({ sender, recipient })
    } finally {
      await Promise.allSettled(clients.map(client => client.close()))
    }
  }
  if (nativeAgent && registeredAgents.includes(nativeAgent) && !unconfirmedApplications.length) {
    const command = plan[0].argv.slice(8)
    const client = new Client({ name: nativeAgent + '-tool-probe', version: '1' })
    try {
      await client.connect(new StdioClientTransport({ command: command[0], args: command.slice(1) }))
      const { tools } = await client.listTools()
      const state = join(home, '.openclaw')
      const probeOptions = {
        cwd: home, env, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'],
      }
      const discovered = nativeAgent === 'droid'
        ? [...execFileSync('droid', ['exec', '--list-tools'], probeOptions)
          .matchAll(/bridge-droid___([a-z_]+) \(/g)].map(match => match[1])
        : JSON.parse(execFileSync('openclaw', ['mcp', 'probe', 'bridge-openclaw', '--json'], {
          ...probeOptions, env: { ...env, OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: join(state, 'openclaw.json') },
        })).tools.map(name => name.replace(/^bridge-openclaw__/, ''))
      assert.ok(discovered.length > 0, nativeAgent + ' did not discover any Bridge tools')
      assert.deepEqual(discovered.sort(), tools.map(tool => tool.name).sort())
      console.error(`${nativeAgent} discovered all ${discovered.length} Bridge tools`)
    } finally {
      await client.close()
    }
  }
  if (requestedPair) {
    const [sender, recipient] = requestedPair
    assert.deepEqual(routedPairs, [{ sender, recipient }])
  }
  const routedReply = routedPairs.length > 0
  console.log(JSON.stringify({
    version: run('--version').trim(), registrations: registeredAgents, unavailable, unconfirmedApplications, routedReply, routedPairs,
  }))
  if (unavailable.length || unconfirmedApplications.length) process.exitCode = 1
} finally {
  rmSync(home, { recursive: true, force: true })
}
