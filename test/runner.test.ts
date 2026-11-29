import { once } from 'node:events'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Bridge } from '../src/core/bridge.ts'
import { runNext } from '../src/tasks/runner.ts'

test('runner executes configured targets and persists output or timeout', async () => {
  const bridge = new Bridge(':memory:', { alice: ['demo'], fixture: ['demo'], slow: ['demo'] }, ['fixture', 'slow'])
  try {
    const fixture = bridge.delegate('alice', 'demo', 'fixture', 'Hello', 'one')
    const slow = bridge.delegate('alice', 'demo', 'slow', 'Hello', 'two')
    const targets = new Map([
      ['fixture', { command: process.execPath, args: ['-e', 'process.stdin.pipe(process.stdout)'], cwd: process.cwd(), timeoutMs: 2000 }],
      ['slow', { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: process.cwd(), timeoutMs: 50 }],
    ])
    assert.equal(await runNext(bridge.tasks, targets), true)
    assert.equal(bridge.taskStatus('alice', fixture.id).result, 'Hello')
    assert.equal(await runNext(bridge.tasks, targets), true)
    assert.equal(bridge.taskStatus('alice', slow.id).status, 'failed')
    assert.match(bridge.taskStatus('alice', slow.id).result ?? '', /timed out/)
    assert.equal(await runNext(bridge.tasks, targets), false)
  } finally {
    bridge.close()
  }
})

test('worker lock is exclusive and releases when its process exits', async () => {
  const { spawn } = await import('node:child_process')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { acquireWorkerLock } = await import('../src/tasks/worker-lock.ts')
  const directory = mkdtempSync(join(tmpdir(), 'bridge-lock-'))
  const database = join(directory, 'bridge.sqlite')
  new Bridge(database, {}).close()
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { acquireWorkerLock } from './src/tasks/worker-lock.ts'
    acquireWorkerLock(process.argv[1])
    console.log('ready')
    setInterval(() => {}, 1000)
  `, database], { stdio: ['ignore', 'pipe', 'ignore'] })
  const closed = once(child, 'close')
  try {
    assert.equal(await Promise.race([
      once(child.stdout, 'data').then(([chunk]) => String(chunk).trim()),
      closed.then(() => 'exited'),
    ]), 'ready')
    assert.throws(() => acquireWorkerLock(database), /worker already running/)
    child.kill('SIGKILL')
    await closed
    acquireWorkerLock(database)()
  } finally {
    child.kill('SIGKILL')
    await closed
    rmSync(directory, { recursive: true, force: true })
  }
})

test('prefixed argument mode preserves a leading dash in the prompt', async () => {
  const bridge = new Bridge(':memory:', { alice: ['demo'], fixture: ['demo'] }, ['fixture'])
  try {
    const prompt = '--literal with spaces'
    const task = bridge.delegate('alice', 'demo', 'fixture', prompt, 'args')
    await runNext(bridge.tasks, new Map([['fixture', {
      command: process.execPath,
      args: ['-e', 'process.stdout.write(process.argv[1])', '--'],
      cwd: process.cwd(),
      timeoutMs: 2000,
      promptMode: 'argument',
      promptFlag: '--single=',
    }]]))
    assert.equal(bridge.taskStatus('alice', task.id).result, '--single=' + prompt)
  } finally {
    bridge.close()
  }
})

test('running cancellation is requested by the owner and confirmed after the child exits', async () => {
  const bridge = new Bridge(':memory:', { alice: ['demo'], fixture: ['demo'], other: ['demo'] }, ['fixture'])
  try {
    const task = bridge.delegate('alice', 'demo', 'fixture', 'wait', 'cancel-running')
    const execution = runNext(bridge.tasks, new Map([['fixture', {
      command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
      cwd: process.cwd(), timeoutMs: 2000,
    }]]))
    assert.throws(() => bridge.cancelTask('other', task.id), /forbidden/)
    assert.equal(bridge.cancelTask('alice', task.id).status, 'running')
    assert.equal(bridge.taskStatus('alice', task.id).cancelRequested, true)
    await execution
    assert.equal(bridge.taskStatus('alice', task.id).status, 'cancelled')
  } finally {
    bridge.close()
  }
})

test('ACP worker runs a native protocol turn and declines client permission requests', async () => {
  const bridge = new Bridge(':memory:', { alice: ['demo'], fixture: ['demo'] }, ['fixture'])
  try {
    const task = bridge.delegate('alice', 'demo', 'fixture', 'ACP fixture reply', 'acp')
    await runNext(bridge.tasks, new Map([['fixture', {
      command: process.execPath, args: ['test/fixtures/acp-agent.mjs', '--requires-mcp'], cwd: process.cwd(),
      timeoutMs: 2000, promptMode: 'acp',
      acpMcpServers: [{ name: 'bridge', command: process.execPath, args: ['bridge', 'mcp'],
        env: [{ name: 'FIXTURE', value: 'enabled' }] }],
    }]]))
    assert.equal(bridge.taskStatus('alice', task.id).status, 'succeeded')
    assert.equal(bridge.taskStatus('alice', task.id).result, 'ACP fixture reply')
  } finally {
    bridge.close()
  }
})

test('ACP Worker uses the queue cancellation lifecycle while waiting on a peer', async () => {
  const bridge = new Bridge(':memory:', { alice: ['demo'], fixture: ['demo'] }, ['fixture'])
  try {
    const task = bridge.delegate('alice', 'demo', 'fixture', 'No response', 'acp-cancel')
    const execution = runNext(bridge.tasks, new Map([['fixture', {
      command: process.execPath, args: ['-e', 'process.stdin.resume()'], cwd: process.cwd(),
      timeoutMs: 2000, promptMode: 'acp',
    }]]))
    assert.equal(bridge.cancelTask('alice', task.id).cancelRequested, true)
    await execution
    assert.equal(bridge.taskStatus('alice', task.id).status, 'cancelled')
  } finally {
    bridge.close()
  }
})

test('ACP authenticates only with the explicitly configured advertised method', async () => {
  const bridge = new Bridge(':memory:', { alice: ['demo'], fixture: ['demo'] }, ['fixture'])
  try {
    const target = {
      command: process.execPath, args: ['test/fixtures/acp-agent.mjs', '--requires-auth'],
      cwd: process.cwd(), timeoutMs: 2000, promptMode: 'acp' as const,
    }
    for (const method of ['not-offered', 'fixture_auth']) {
      const task = bridge.delegate('alice', 'demo', 'fixture', 'Authenticated ACP response', method)
      await runNext(bridge.tasks, new Map([['fixture', { ...target, acpAuthMethod: method }]]))
      const completed = bridge.taskStatus('alice', task.id)
      if (method === 'fixture_auth') {
        assert.equal(completed.status, 'succeeded')
        assert.equal(completed.result, 'Authenticated ACP response')
      } else {
        assert.equal(completed.status, 'failed')
        assert.match(completed.result ?? '', /not advertised/)
      }
    }
  } finally {
    bridge.close()
  }
})

test('Worker forces a stuck cleanup to stop and can claim the next task', async () => {
  const { existsSync, mkdtempSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { setTimeout: delay } = await import('node:timers/promises')
  const directory = mkdtempSync(join(tmpdir(), 'bridge-stop-'))
  const bridge = new Bridge(':memory:', { alice: ['demo'], fixture: ['demo'] }, ['fixture'])
  try {
    const running = bridge.delegate('alice', 'demo', 'fixture', 'wait', 'stuck')
    const execution = runNext(bridge.tasks, new Map([['fixture', {
      command: process.execPath,
      args: ['-e', `
        const { writeFileSync } = require('node:fs')
        process.on('SIGTERM', () => writeFileSync('stopping', ''))
        writeFileSync('ready', '')
        setInterval(() => {}, 1000)
      `],
      cwd: directory, timeoutMs: 5000, stopGraceMs: 150,
    }]]))
    const deadline = Date.now() + 3000
    const ready = join(directory, 'ready')
    while (!existsSync(ready) && Date.now() < deadline) await delay(20)
    bridge.cancelTask('alice', running.id)
    await execution
    assert.ok(existsSync(ready), 'the fixture started')
    assert.ok(existsSync(join(directory, 'stopping')), 'SIGTERM reached the stuck cleanup')
    assert.equal(bridge.taskStatus('alice', running.id).status, 'cancelled')

    const next = bridge.delegate('alice', 'demo', 'fixture', 'next', 'after-cancel')
    await runNext(bridge.tasks, new Map([['fixture', {
      command: process.execPath, args: ['-e', 'process.stdin.pipe(process.stdout)'],
      cwd: directory, timeoutMs: 2000,
    }]]))
    assert.equal(bridge.taskStatus('alice', next.id).result, 'next')
  } finally {
    bridge.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
