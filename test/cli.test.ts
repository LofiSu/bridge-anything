import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
      'acknowledge', 'delegate_task', 'harness_current', 'harness_switch', 'inbox_list', 'memory_get', 'memory_list',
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

test('a restarted CLI Worker interrupts claimed work and executes queued work once', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-cli-recovery-'))
  const config = join(directory, 'bridge.json')
  const journal = join(directory, 'attempts.txt')
  const agent = join(directory, 'agent.mjs')
  const { setTimeout: delay } = await import('node:timers/promises')
  writeFileSync(agent, `
import { appendFileSync } from 'node:fs'
const [journal, task] = process.argv.slice(2)
appendFileSync(journal, task + '\\n')
if (task === 'active') {
  const workerPid = process.ppid
  setInterval(() => { if (process.ppid !== workerPid) process.exit() }, 50)
} else {
  console.log('finished ' + task)
}
`)
  writeFileSync(journal, '')
  writeFileSync(config, JSON.stringify({
    database: 'bridge.sqlite',
    grants: { requester: ['demo'], agent: ['demo'] },
    commands: {
      agent: { command: process.execPath, args: [agent, journal], cwd: '.', promptMode: 'argument' },
    },
  }))
  const call = async (tool: string, args: object) =>
    JSON.parse((await run(process.execPath, [cli, 'call', config, 'requester', tool, JSON.stringify(args)],
      { timeout: 5000 })).stdout).task
  const delegate = (prompt: string) => call('delegate_task', { project: 'demo', target: 'agent', prompt, key: prompt })
  const workerArgs = [cli, 'worker', config, '--once']
  try {
    const active = await delegate('active')
    const child = spawn(process.execPath, workerArgs, { stdio: 'ignore' })
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
    let queued
    try {
      for (let attempt = 0; attempt < 100 && !readFileSync(journal, 'utf8'); attempt++) await delay(50)
      assert.equal(readFileSync(journal, 'utf8'), 'active\n')
      const claimed = await call('task_get', { id: active.id })
      assert.equal(claimed.status, 'running')
      queued = await delegate('queued')
      await assert.rejects(run(process.execPath, workerArgs, { timeout: 5000 }), /worker already running/)
      assert.equal((await call('task_get', { id: active.id })).status, 'running')
    } finally {
      child.kill('SIGKILL')
      await closed
    }
    await run(process.execPath, workerArgs, { timeout: 5000 })
    assert.equal((await call('task_get', { id: active.id })).status, 'interrupted')
    const finished = await call('task_get', { id: queued.id })
    assert.equal(finished.status, 'succeeded')
    assert.equal(finished.result?.trim(), 'finished queued')
    assert.equal(readFileSync(journal, 'utf8'), 'active\nqueued\n')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
