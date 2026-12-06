import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Bridge } from '../src/core/bridge.ts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

test('two MCP processes exchange messages using configured identities', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-mcp-'))
  const config = join(dir, 'config.json')
  writeFileSync(config, JSON.stringify({
    database: join(dir, 'db'),
    grants: { claude: ['demo'], codex: ['demo'] },
    routes: [{ project: 'demo', target: 'codex' }],
    commands: { codex: {
      command: process.execPath, args: ['-e', 'process.stdin.pipe(process.stdout)'], cwd: dir, timeoutMs: 2000,
    } },
  }))
  const clients = ['claude', 'codex'].map(name => ({
    client: new Client({ name, version: '1.0.0' }),
    transport: new StdioClientTransport({
      command: process.execPath,
      args: ['src/cli.ts', 'mcp', config, name],
      stderr: 'ignore',
    }),
  }))
  try {
    await Promise.all(clients.map(({ client, transport }) => client.connect(transport)))
    const [claude, codex] = clients.map(({ client }) => client)
    const { tools } = await claude.listTools()
    assert.ok(tools.some(tool => tool.name === 'send_message'))
    const readers = tools.filter(tool => tool.annotations?.readOnlyHint === true)
    assert.deepEqual(readers.map(tool => tool.name).sort(), [
      'harness_current', 'inbox_list', 'memory_get', 'memory_list', 'targets_list', 'task_get',
    ])
    assert.ok(readers.every(tool => tool.annotations?.openWorldHint === false))
    const discovery = await claude.callTool({ name: 'targets_list', arguments: { project: 'demo' } })
    assert.deepEqual(discovery.structuredContent, { targets: [
      { id: 'claude', canDelegate: false }, { id: 'codex', canDelegate: true },
    ] })
    const route = await claude.callTool({ name: 'harness_current', arguments: { project: 'demo' } })
    assert.equal((route.structuredContent as { route: { target: string } }).route.target, 'codex')
    const switched = await claude.callTool({ name: 'harness_switch', arguments: {
      project: 'demo', target: 'claude', expectedVersion: 0,
    } })
    assert.equal((switched.structuredContent as { route: { target: string; version: number } }).route.version, 1)
    const restored = await claude.callTool({ name: 'harness_switch', arguments: {
      project: 'demo', target: 'codex', expectedVersion: 1,
    } })
    assert.equal((restored.structuredContent as { route: { target: string } }).route.target, 'codex')
    const sent = (await claude.callTool({ name: 'send_message', arguments: {
      project: 'demo', body: 'Review', key: 'review',
    } })).structuredContent as { id: string; conversation: string }
    assert.ok(sent.id)
    const inbox = await codex.callTool({ name: 'inbox_list', arguments: { project: 'demo' } })
    assert.deepEqual(inbox.structuredContent, { messages: [sent], nextCursor: null })
    const reply = await codex.callTool({ name: 'reply', arguments: { id: sent.id, body: 'Reviewed', key: 'result' } })
    assert.equal(CallToolResultSchema.parse(reply).structuredContent?.conversation, sent.conversation)
    assert.equal(CallToolResultSchema.parse(reply).structuredContent?.sender, 'codex')
    const delegation = await claude.callTool({ name: 'delegate_task', arguments: {
      project: 'demo', target: 'codex', prompt: 'Review', key: 'delegation',
    } })
    const task = CallToolResultSchema.parse(delegation).structuredContent?.task as { id: string; status: string }
    assert.equal(task.status, 'queued')
    assert.equal((await codex.callTool({ name: 'task_get', arguments: { id: task.id } })).isError, true)
    const cancellation = await claude.callTool({ name: 'task_cancel', arguments: { id: task.id } })
    assert.equal((CallToolResultSchema.parse(cancellation).structuredContent?.task as { status: string }).status, 'cancelled')

    const priorWorker = new Bridge(join(dir, 'db'), { claude: ['demo'], codex: ['demo'] }, ['codex'])
    const interrupted = priorWorker.delegate('claude', 'demo', 'codex', 'Earlier work', 'previous')
    assert.equal(priorWorker.tasks.claim(['codex'])?.id, interrupted.id)
    priorWorker.close()

    const executable = await claude.callTool({ name: 'delegate_task', arguments: {
      project: 'demo', target: 'codex', prompt: 'Fixture result', key: 'execute',
    } })
    const id = (CallToolResultSchema.parse(executable).structuredContent?.task as { id: string }).id
    execFileSync(process.execPath, ['src/cli.ts', 'worker', config, '--once'], { stdio: 'pipe' })
    const completed = await claude.callTool({ name: 'task_get', arguments: { id } })
    const finished = CallToolResultSchema.parse(completed).structuredContent?.task as { status: string; result: string }
    assert.equal(finished.status, 'succeeded')
    assert.equal(finished.result, 'Fixture result')
    const recovered = await claude.callTool({ name: 'task_get', arguments: { id: interrupted.id } })
    assert.equal((CallToolResultSchema.parse(recovered).structuredContent?.task as { status: string }).status, 'interrupted')
  } finally {
    await Promise.allSettled(clients.map(({ client }) => client.close()))
    rmSync(dir, { recursive: true, force: true })
  }
})
