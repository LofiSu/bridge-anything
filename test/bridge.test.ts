import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Bridge } from '../src/core/bridge.ts'

const grants = { claude: ['demo'], codex: ['demo'], outsider: ['other'] }

test('persists an idempotent message and correlates its reply across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-test-'))
  const path = join(dir, 'bridge.sqlite')
  try {
    const first = new Bridge(path, grants)
    const sent = first.send('claude', 'demo', 'codex', 'Review the design', 'submission')
    assert.deepEqual(first.send('claude', 'demo', 'codex', 'Review the design', 'submission'), sent)
    assert.throws(() => first.send('claude', 'demo', 'codex', 'Changed', 'submission'), /conflict/)
    first.close()

    const next = new Bridge(path, grants)
    try {
      assert.deepEqual(next.inbox('codex', 'demo'), [sent])
      assert.throws(() => next.inbox('outsider', 'demo'), /forbidden/)
      assert.throws(() => next.reply('claude', sent.id, 'Wrong sender', 'wrong'), /forbidden/)
      const reply = next.reply('codex', sent.id, 'Reviewed', 'answer')
      assert.equal(reply.conversation, sent.conversation)
      assert.deepEqual(next.inbox('claude', 'demo'), [reply])
      next.acknowledge('codex', sent.id)
      assert.deepEqual(next.inbox('codex', 'demo'), [])
    } finally {
      next.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enforces project grants and optimistic version checks on shared memory', () => {
  const bridge = new Bridge(':memory:', grants)
  try {
    assert.equal(bridge.putMemory('claude', 'demo', 'decision', 'Use MCP', 0).version, 1)
    assert.throws(() => bridge.putMemory('codex', 'demo', 'decision', 'Overwrite', 0), /conflict/)
    assert.throws(() => bridge.getMemory('outsider', 'demo', 'decision'), /forbidden/)
    bridge.putMemory('codex', 'demo', 'decision', 'Use MCP and SQLite', 1)
    assert.deepEqual(bridge.getMemory('claude', 'demo', 'decision'), {
      project: 'demo', key: 'decision', value: 'Use MCP and SQLite', author: 'codex', version: 2,
    })
  } finally {
    bridge.close()
  }
})

test('resolves project defaults while checking the caller and destination grants', () => {
  const bridge = new Bridge(':memory:', grants, ['codex'], [
    { project: 'demo', target: 'codex' },
    { project: 'demo', principal: 'codex', target: 'claude' },
  ])
  try {
    assert.equal(bridge.send('claude', 'demo', undefined, 'Review', 'one').recipient, 'codex')
    assert.equal(bridge.send('codex', 'demo', undefined, 'Reviewed', 'two').recipient, 'claude')
    assert.equal(bridge.delegate('claude', 'demo', undefined, 'Review', 'task').target, 'codex')
    assert.throws(() => bridge.send('claude', 'demo', 'outsider', 'Review', 'three'), /forbidden/)
    assert.throws(() => bridge.targets('outsider', 'demo'), /forbidden/)
    assert.deepEqual(bridge.targets('claude', 'demo'), [
      { id: 'claude', canDelegate: false }, { id: 'codex', canDelegate: true },
    ])
  } finally {
    bridge.close()
  }
})

test('switches an identity’s default harness durably with version and grant checks', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-switch-'))
  const database = join(directory, 'bridge.sqlite')
  const access = { claude: ['demo'], codex: ['demo'], pi: ['demo'], outsider: ['other'] }
  try {
    const first = new Bridge(database, access, ['codex', 'pi'], [{ project: 'demo', target: 'codex' }])
    assert.deepEqual(first.currentTarget('claude', 'demo'), {
      project: 'demo', principal: 'claude', target: 'codex', version: 0, configured: 'codex',
    })
    assert.equal(first.selectTarget('claude', 'demo', 'pi', 0).version, 1)
    const sentToPi = first.send('claude', 'demo', undefined, 'Hello Pi', 'switch-message')
    const taskForPi = first.delegate('claude', 'demo', undefined, 'Task for Pi', 'switch-task')
    assert.equal(sentToPi.recipient, 'pi')
    assert.equal(taskForPi.target, 'pi')
    assert.throws(() => first.selectTarget('claude', 'demo', 'codex', 0), /version conflict/)
    assert.throws(() => first.selectTarget('claude', 'demo', 'outsider', 1), /forbidden/)
    assert.throws(() => first.selectTarget('outsider', 'demo', 'pi', 0), /forbidden/)
    first.close()

    const next = new Bridge(database, access, ['codex', 'pi'], [{ project: 'demo', target: 'codex' }])
    assert.equal(next.currentTarget('claude', 'demo').target, 'pi')
    assert.equal(next.currentTarget('codex', 'demo').target, 'codex')
    assert.equal(next.selectTarget('claude', 'demo', null, 1).target, 'codex')
    assert.deepEqual(next.send('claude', 'demo', undefined, 'Hello Pi', 'switch-message'), sentToPi)
    assert.deepEqual(next.delegate('claude', 'demo', undefined, 'Task for Pi', 'switch-task'), taskForPi)
    assert.throws(() => next.send('claude', 'demo', undefined, 'Changed', 'switch-message'), /idempotency conflict/)
    assert.throws(() => next.delegate('claude', 'demo', undefined, 'Changed', 'switch-task'), /idempotency conflict/)
    assert.equal(next.send('claude', 'demo', undefined, 'Back to Codex', 'reset-message').recipient, 'codex')
    assert.deepEqual(next.audit(20).filter(event => event.operation === 'route.set').map(event => event.outcome), ['selected', 'cleared'])
    next.close()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('pages unread messages and shared memories within a project', () => {
  const bridge = new Bridge(':memory:', grants)
  try {
    const first = bridge.send('claude', 'demo', 'codex', 'One', 'one')
    const second = bridge.send('claude', 'demo', 'codex', 'Two', 'two')
    const page = bridge.inboxPage('codex', 'demo', 1)
    assert.deepEqual(page.messages, [first])
    assert.ok(page.nextCursor)
    bridge.acknowledge('codex', first.id)
    assert.deepEqual(bridge.inboxPage('codex', 'demo', 1, page.nextCursor), {
      messages: [second], nextCursor: null,
    })
    assert.throws(() => bridge.inboxPage('outsider', 'demo', 1, page.nextCursor), /forbidden/)
    const foreign = bridge.send('codex', 'demo', 'claude', 'Other inbox', 'foreign')
    assert.throws(() => bridge.inboxPage('codex', 'demo', 1, foreign.id), /invalid cursor/)

    bridge.putMemory('claude', 'demo', 'a', 'one', 0)
    bridge.putMemory('codex', 'demo', 'b', 'two', 0)
    const memory = bridge.memoryPage('codex', 'demo', 1)
    assert.deepEqual(memory.entries.map(entry => entry.key), ['a'])
    assert.ok(memory.nextCursor)
    assert.deepEqual(bridge.memoryPage('codex', 'demo', 1, memory.nextCursor).entries.map(entry => entry.key), ['b'])
    assert.throws(() => bridge.memoryPage('outsider', 'demo', 1, memory.nextCursor), /forbidden/)
  } finally {
    bridge.close()
  }
})

test('audits durable mutations once without recording content', () => {
  const bridge = new Bridge(':memory:', grants, ['codex'])
  try {
    const message = bridge.send('claude', 'demo', 'codex', 'private body', 'send')
    bridge.send('claude', 'demo', 'codex', 'private body', 'send')
    bridge.acknowledge('codex', message.id)
    bridge.acknowledge('codex', message.id)
    const task = bridge.delegate('claude', 'demo', 'codex', 'private prompt', 'task')
    bridge.tasks.claim(['codex'])
    bridge.tasks.finish(task.id, 'succeeded', 'private result')
    bridge.putMemory('codex', 'demo', 'decision', 'private memory', 0)
    const events = bridge.audit(20)
    assert.deepEqual(events.map(event => [event.actor, event.operation, event.outcome]), [
      ['claude', 'message.send', 'stored'],
      ['codex', 'message.acknowledge', 'acknowledged'],
      ['claude', 'task.enqueue', 'queued'],
      ['worker', 'task.transition', 'running'],
      ['worker', 'task.transition', 'succeeded'],
      ['codex', 'memory.put', 'stored'],
    ])
    assert.equal(events[0].objectId, message.id)
    assert.equal(events[2].objectId, task.id)
    assert.ok(!JSON.stringify(events).includes('private'))
    assert.deepEqual(bridge.audit(1, events[0].sequence), [events[1]])
  } finally {
    bridge.close()
  }
})


test('upgrades a version-one database and preserves its inbox', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-audit-migration-'))
  const database = join(directory, 'bridge.sqlite')
  try {
    const initial = new Bridge(database, grants)
    const message = initial.send('claude', 'demo', 'codex', 'Existing', 'old')
    initial.close()
    const legacy = new DatabaseSync(database)
    for (const { name } of legacy.prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'audit_%'",
    ).all()) {
      assert.match(String(name), /^audit_[a-z_]+$/)
      legacy.exec(`DROP TRIGGER ${name}`)
    }
    legacy.exec('DROP TABLE audit; ALTER TABLE tasks DROP COLUMN cancel_requested; PRAGMA user_version = 1')
    legacy.close()
    const upgraded = new Bridge(database, grants)
    try {
      assert.deepEqual(upgraded.inbox('codex', 'demo'), [message])
      assert.deepEqual(upgraded.audit(100), [])
      upgraded.acknowledge('codex', message.id)
      assert.equal(upgraded.audit(100)[0].objectId, message.id)
    } finally {
      upgraded.close()
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
