import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const run = promisify(execFile)

test('local CLI calls share MCP schemas, principal checks, and durable state', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-cli-call-'))
  const config = join(directory, 'bridge.json')
  writeFileSync(config, JSON.stringify({
    database: 'bridge.sqlite', grants: { sender: ['demo'], peer: ['demo'], outsider: ['other'] },
    routes: [{ project: 'demo', principal: 'sender', target: 'peer' }],
  }))
  const execute = (principal: string, name: string, input: string) =>
    run(process.execPath, [cli, 'call', config, principal, name, input], { timeout: 5000 })
  const call = async (principal: string, name: string, args: object) =>
    JSON.parse((await execute(principal, name, JSON.stringify(args))).stdout)
  try {
    const discovery = await run(process.execPath, [cli, 'tools', config, 'sender'], { timeout: 5000 })
    const { tools } = JSON.parse(discovery.stdout)
    assert.deepEqual(tools.map((tool: { name: string }) => tool.name).sort(), [
      'acknowledge', 'delegate_task', 'inbox_list', 'memory_get', 'memory_list',
      'memory_put', 'reply', 'send_message', 'targets_list', 'task_cancel', 'task_get',
    ])
    const inboxTool = tools.find((tool: { name: string }) => tool.name === 'inbox_list')
    assert.deepEqual(inboxTool.inputSchema.required, ['project'])
    assert.equal(inboxTool.annotations.readOnlyHint, true)
    await assert.rejects(run(process.execPath, [cli, 'tools', config, 'unknown'], { timeout: 5000 }), /unknown configured identity/)

    const send = execute('sender', 'send_message', '-')
    send.child.stdin?.end(JSON.stringify({ project: 'demo', body: 'Check the release', key: 'request' }))
    const sent = JSON.parse((await send).stdout)
    assert.equal(sent.sender, 'sender')
    assert.equal(sent.recipient, 'peer')
    assert.deepEqual(await call('peer', 'inbox_list', { project: 'demo' }), { messages: [sent], nextCursor: null })
    const reply = await call('peer', 'reply', { id: sent.id, body: 'Checked', key: 'reply' })
    assert.equal(reply.conversation, sent.conversation)
    assert.deepEqual(await call('sender', 'inbox_list', { project: 'demo' }), { messages: [reply], nextCursor: null })

    await assert.rejects(call('outsider', 'inbox_list', { project: 'demo' }), /forbidden/)
    await assert.rejects(call('unknown', 'inbox_list', { project: 'demo' }), /unknown configured identity/)
    await assert.rejects(call('peer', 'reply', { id: sent.id }), /Invalid arguments/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
