import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const [downstream, installedCli] = process.argv.slice(2)
if (!downstream) throw new Error('Usage: node --experimental-transform-types scripts/verify-deepseek-mcp.mjs <deepseek-super-agent checkout> [installed CLI JavaScript entrypoint]')
const source = pathToFileURL(resolve(downstream, 'src/harness/mcp.ts'))
const { McpToolSource, mcpToolName } = await import(source.href)
const { parseMcpServers } = await import(new URL('./mcp-config.ts', source).href)
const cli = installedCli ? resolve(installedCli) : fileURLToPath(new URL('../src/cli.ts', import.meta.url))

const directory = mkdtempSync(join(tmpdir(), 'bridge-downstream-'))
const clients = []
try {
  const config = join(directory, 'config.json')
  writeFileSync(config, JSON.stringify({
    database: 'bridge.sqlite',
    grants: { deepseek: ['demo'], peer: ['demo'] },
    routes: [{ project: 'demo', principal: 'deepseek', target: 'peer' }],
    commands: { peer: {
      command: process.execPath,
      args: ['-e', 'process.stdin.pipe(process.stdout)'],
      cwd: '.',
      timeoutMs: 2000,
    } },
  }))
  for (const principal of ['deepseek', 'peer']) {
    clients.push(new McpToolSource(parseMcpServers([{
      name: 'bridge',
      command: process.execPath,
      args: [cli, 'mcp', config, principal],
    }]), {
      log: line => console.error(line),
      metrics: { increment: () => {} },
      redact: text => text,
      spill: { put: () => { throw new Error('unexpected spill') } },
      workspaceDir: directory,
    }))
  }
  const expectedTools = [
    'acknowledge', 'delegate_task', 'inbox_list', 'memory_get', 'memory_list',
    'memory_put', 'reply', 'send_message', 'targets_list', 'task_cancel', 'task_get',
  ].map(name => mcpToolName('bridge', name)).sort()
  for (const specs of await Promise.all(clients.map(client => client.specs()))) {
    assert.deepEqual(specs.map(spec => spec.name).sort(), expectedTools)
  }
  const [deepseek, peer] = clients
  const invoke = async (client, name, input) => {
    const raw = await client.invoke(mcpToolName('bridge', name), input)
    return typeof raw === 'string' ? JSON.parse(raw) : raw
  }
  const sent = await invoke(deepseek, 'send_message', { project: 'demo', body: 'Review the decision', key: 'message' })
  const inbox = await invoke(peer, 'inbox_list', { project: 'demo' })
  assert.deepEqual(inbox.messages, [sent])
  const reply = await invoke(peer, 'reply', { id: sent.id, body: 'Reviewed', key: 'reply' })
  assert.equal(reply.conversation, sent.conversation)
  const returned = await invoke(deepseek, 'inbox_list', { project: 'demo' })
  assert.deepEqual(returned.messages, [reply])
  assert.deepEqual(await invoke(deepseek, 'acknowledge', { id: reply.id }), { acknowledged: true })
  assert.deepEqual((await invoke(deepseek, 'inbox_list', { project: 'demo' })).messages, [])

  await invoke(peer, 'memory_put', { project: 'demo', key: 'decision', value: 'Keep the Bridge independent', expectedVersion: 0 })
  const memory = await invoke(deepseek, 'memory_get', { project: 'demo', key: 'decision' })
  assert.equal(memory.entry.value, 'Keep the Bridge independent')
  assert.equal(memory.entry.author, 'peer')

  const { task: queued } = await invoke(deepseek, 'delegate_task', { project: 'demo', prompt: 'Cancelled fixture', key: 'cancelled' })
  const cancelled = await invoke(deepseek, 'task_cancel', { id: queued.id })
  assert.equal(cancelled.task.status, 'cancelled')
  const { task } = await invoke(deepseek, 'delegate_task', { project: 'demo', prompt: 'Fixture result', key: 'task' })
  execFileSync(process.execPath, [cli, 'worker', config, '--once'], { timeout: 10_000, stdio: 'pipe' })
  const completed = await invoke(deepseek, 'task_get', { id: task.id })
  assert.equal(completed.task.status, 'succeeded')
  assert.equal(completed.task.result, 'Fixture result')
  assert.deepEqual(await invoke(deepseek, 'task_get', { id: queued.id }), cancelled)
  console.log('PASS deepseek-super-agent MCP discovery, routed message, reply, acknowledgement, project memory, task cancellation, and task result')
} finally {
  await Promise.allSettled(clients.map(client => client.close()))
  rmSync(directory, { recursive: true, force: true })
}
