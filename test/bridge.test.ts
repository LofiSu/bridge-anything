import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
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
