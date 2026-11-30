import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const run = promisify(execFile)
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))

test('CLI and stdio MCP export named native sources and query the same offline archive', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bridge-export-cli-'))
  const archive = join(root, 'archive'); mkdirSync(archive); chmodSync(archive, 0o700)
  const history = join(root, 'history'); mkdirSync(history)
  const config = join(root, 'bridge.json')
  writeFileSync(config, JSON.stringify({ database: 'bridge.sqlite', grants: { owner: ['demo'], outsider: ['other'] },
    archive: { root: 'archive', sources: { pi: { kind: 'pi', project: 'demo', root: 'history' } } },
  }))
  writeFileSync(join(history, 'session.jsonl'), [
    { type: 'session', version: 3, id: 'session', timestamp: '2026-12-01T00:00:00Z' },
    { type: 'message', id: 'a', message: { role: 'user', content: 'one' } },
    { type: 'message', id: 'b', message: { role: 'assistant', content: [{ type: 'text', text: 'two' }] } },
  ].map(x => JSON.stringify(x)).join('\n') + '\n')
  const call = async (principal: string, tool: string, args: object) => JSON.parse((await run(process.execPath,
    [cli, 'call', config, principal, tool, JSON.stringify(args)], { timeout: 10_000 })).stdout)
  const client = new Client({ name: 'export-test', version: '1' })
  try {
    const sources = await call('owner', 'export_sources', { project: 'demo' })
    assert.equal(sources.sources[0].id, 'pi')
    assert.equal(sources.sources[0].attachments, false)
    const exported = await call('owner', 'export_run', { project: 'demo', source: 'pi' })
    assert.equal(exported.exported[0].messageCount, 2)
    const id = exported.exported[0].id
    await assert.rejects(call('outsider', 'export_run', { project: 'demo', source: 'pi' }), /forbidden/)
    await assert.rejects(call('owner', 'export_run', { project: 'demo', source: 'pi', limit: 100 }), /Invalid arguments/)
    rmSync(history, { recursive: true })
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', config, 'owner'], stderr: 'pipe' }))
    const first = await client.callTool({ name: 'archive_read', arguments: { project: 'demo', source: 'pi', id, limit: 1 } })
    const page = first.structuredContent as { messages: { content: string; inLatestSource?: boolean }[]; sourceMessageCount?: number; retainedMessageCount?: number; nextCursor: string }
    assert.equal(page.messages[0].content, 'one')
    assert.equal(page.messages[0].inLatestSource, true)
    assert.equal(page.sourceMessageCount, 2)
    assert.equal(page.retainedMessageCount, 0)
    assert.ok(!('sourceMessageIds' in page))
    assert.ok(page.nextCursor)
    const second = await call('owner', 'archive_read', { project: 'demo', source: 'pi', id, limit: 1, cursor: page.nextCursor })
    assert.equal(second.messages[0].content, 'two')
    assert.equal(second.messages[0].inLatestSource, true)
    assert.equal(second.nextCursor, null)
    const found = await call('owner', 'archive_search', { project: 'demo', source: 'pi', query: 'two' })
    assert.equal(found.matches.length, 1)
    assert.equal(found.matches[0].inLatestSource, true)
    const listed = await call('owner', 'archive_list', { project: 'demo', source: 'pi' })
    assert.equal(listed.conversations.length, 1)
    assert.equal(listed.conversations[0].sourceMessageCount, 2)
    await assert.rejects(call('outsider', 'archive_read', { project: 'demo', source: 'pi', id: 'session' }), /forbidden/)
  } finally { await client.close(); rmSync(root, { recursive: true, force: true }) }
})

test('CLI discovers Grok sources without cookies and refuses export before any connection when credentials are missing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bridge-grok-cli-'))
  const archive = join(root, 'archive'); mkdirSync(archive); chmodSync(archive, 0o700)
  const config = join(root, 'bridge.json')
  const variable = 'BRIDGE_TEST_GROK_COOKIE_MISSING'
  writeFileSync(config, JSON.stringify({ database: 'bridge.sqlite', grants: { owner: ['demo'] }, archive: {
    root: 'archive', sources: { grok: { project: 'demo', kind: 'grok-bot', account: 'fixture', cookieEnv: variable } },
  } }))
  const env = { ...process.env }; delete env[variable]
  const execute = (name: string) => run(process.execPath, [cli, 'call', config, 'owner', name, '{"project":"demo","source":"grok"}'], { timeout: 10_000, env })
  try {
    const discovered = JSON.parse((await execute('export_sources')).stdout)
    assert.equal(discovered.sources[0].kind, 'grok-bot')
    assert.equal(discovered.sources[0].attachments, true)
    await assert.rejects(execute('export_run'), /cookie configuration missing or invalid/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
