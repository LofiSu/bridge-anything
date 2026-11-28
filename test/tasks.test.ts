import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Tasks } from '../src/tasks/tasks.ts'

test('delegation is idempotent, claimed once, and records results', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const tasks = new Tasks(db)
    const task = tasks.enqueue('alice', 'demo', 'codex', 'Review', 'request')
    assert.deepEqual(tasks.enqueue('alice', 'demo', 'codex', 'Review', 'request'), task)
    assert.throws(() => tasks.enqueue('alice', 'demo', 'codex', 'Rewrite', 'request'), /conflict/)
    assert.equal(tasks.claim(['claude']), undefined)
    const running = tasks.claim(['codex'])
    assert.equal(running?.id, task.id)
    assert.equal(tasks.claim(['codex']), undefined)
    assert.throws(() => tasks.get('bob', task.id), /forbidden/)
    tasks.finish(task.id, 'succeeded', 'Reviewed')
    assert.equal(tasks.get('alice', task.id).result, 'Reviewed')
    assert.throws(() => tasks.finish(task.id, 'failed', 'Late completion'), /transition/)
  } finally {
    db.close()
  }
})

test('recovery interrupts active work and retains queued work', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const tasks = new Tasks(db)
    const active = tasks.enqueue('alice', 'demo', 'codex', 'Review', 'one')
    const queued = tasks.enqueue('alice', 'demo', 'codex', 'Check tests', 'two')
    const cancelled = tasks.enqueue('alice', 'demo', 'codex', 'Draft', 'three')
    tasks.cancel('alice', cancelled.id)
    tasks.claim(['codex'])
    new Tasks(db).recover()
    assert.equal(tasks.get('alice', active.id).status, 'interrupted')
    assert.equal(tasks.get('alice', cancelled.id).status, 'cancelled')
    assert.equal(tasks.claim(['codex'])?.id, queued.id)
  } finally {
    db.close()
  }
})
