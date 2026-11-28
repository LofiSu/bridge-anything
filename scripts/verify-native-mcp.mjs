import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../src/core/bridge.ts'

const run = promisify(execFile)
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'bridge-native-'))
const configPath = join(directory, 'bridge.json')
const claudeConfig = join(directory, 'claude-mcp.json')
const database = join(directory, 'bridge.sqlite')
const grants = { claude: ['smoke'], codex: ['smoke'] }
writeFileSync(configPath, JSON.stringify({ database, grants }), { mode: 0o600 })
const argsFor = principal => [cli, 'mcp', configPath, principal]
writeFileSync(claudeConfig, JSON.stringify({
  mcpServers: { bridge: { command: process.execPath, args: argsFor('claude') } },
}), { mode: 0o600 })

const bridge = new Bridge(database, grants)
const attempts = []
async function verify(name, command, args, recipient, conversation, expected) {
  let output = ''
  try {
    const execution = run(command, args, { cwd: directory, timeout: 60_000, maxBuffer: 512_000 })
    execution.child.stdin?.end()
    output = (await execution).stdout
  } catch (error) {
    const diagnostic = String(error.stderr ?? '') + String(error.stdout ?? '')
    const category = error.killed ? 'timeout'
      : /unauthorized|forbidden|login|not logged|invalid.api.key|\b401\b/i.test(diagnostic) ? 'authentication'
      : /DNS|connection|ENOTFOUND|network|socket/i.test(diagnostic) ? 'network'
      : /not permitted|permission denied|trust/i.test(diagnostic) ? 'permission'
      : 'client exit'
    attempts.push({ name, outcome: category, code: error.code, signal: error.signal })
  }
  const found = bridge.inbox(recipient, 'smoke').find(message =>
    message.conversation === conversation && message.body === expected && message.sender === name)
  if (found) attempts.push({ name, outcome: 'verified MCP reply' })
  else if (!attempts.some(attempt => attempt.name === name)) {
    const toolCalls = output.split('\n').flatMap(line => {
      try {
        const item = JSON.parse(line).item
        return item?.type === 'mcp_tool_call' && item.server === 'bridge'
          ? [{
              tool: item.tool, status: item.status,
              error: item.error?.message ? String(item.error.message).slice(0, 180) : undefined,
            }] : []
      } catch {
        return []
      }
    })
    attempts.push({ name, outcome: 'missing MCP reply', toolCalls })
  }
  console.log(JSON.stringify(attempts.at(-1)))
  return found
}

try {
  const initial = bridge.send('codex', 'smoke', 'claude', 'Native MCP fixture', 'fixture')
  const claudePrompt = 'Use only the Bridge MCP tools. Call inbox_list for project smoke, then reply to the Native MCP fixture message with body exactly CLAUDE_BRIDGE_OK and key claude-smoke. Do not use other tools.'
  const codexPrompt = 'Use only the Bridge MCP tools. Call inbox_list for project smoke, then reply to the latest message from claude with body exactly CODEX_BRIDGE_OK and key codex-smoke. Do not use other tools.'
  const claudeReply = await verify('claude', process.env.BRIDGE_CLAUDE_BIN ?? 'claude', [
    '--print', '--tools', '', '--strict-mcp-config', '--mcp-config', claudeConfig,
    '--allowedTools', 'mcp__bridge__inbox_list,mcp__bridge__reply', '--', claudePrompt,
  ], 'codex', initial.conversation, 'CLAUDE_BRIDGE_OK')
  const codexInput = claudeReply ?? bridge.send('claude', 'smoke', 'codex', 'Independent native fixture', 'codex-fixture')
  const codexReply = await verify('codex', process.env.BRIDGE_CODEX_BIN ?? 'codex', [
    'exec', '--json', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only',
    '-c', `mcp_servers.bridge.command=${JSON.stringify(process.execPath)}`,
    '-c', `mcp_servers.bridge.args=${JSON.stringify(argsFor('codex'))}`,
    '-c', 'mcp_servers.bridge.required=true',
    '-c', 'mcp_servers.bridge.enabled_tools=["inbox_list","reply"]',
    '-c', 'mcp_servers.bridge.tools.inbox_list.approval_mode="approve"',
    '-c', 'mcp_servers.bridge.tools.reply.approval_mode="approve"',
    codexPrompt,
  ], 'claude', codexInput.conversation, 'CODEX_BRIDGE_OK')
  assert.ok(claudeReply && codexReply, 'native two-way MCP exchange did not complete')
} finally {
  bridge.close()
  rmSync(directory, { recursive: true, force: true })
}
