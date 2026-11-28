import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Bridge } from '../src/core/bridge.ts'
import { receiveWebhook } from '../src/channels/webhook.ts'

test('signed webhook deliveries use a configured identity and are idempotent', () => {
  const bridge = new Bridge(':memory:', { hook: ['demo'], agent: ['demo'] })
  const route = { sender: 'hook', project: 'demo', target: 'agent', secret: 'fixture-secret' }
  const body = Buffer.from(JSON.stringify({ body: 'Build finished', sender: 'agent' }))
  const now = 1700000000
  const sign = (timestamp: number) => createHmac('sha256', route.secret)
    .update(`${timestamp}.event-1.`).update(body).digest('hex')
  try {
    const first = receiveWebhook(bridge, route, body, 'event-1', String(now), sign(now), now)
    assert.equal(first.sender, 'hook')
    assert.deepEqual(receiveWebhook(bridge, route, body, 'event-1', String(now), sign(now), now), first)
    assert.throws(() => receiveWebhook(bridge, route, body, 'event-1', String(now), '0'.repeat(64), now), /signature/)
    assert.throws(() => receiveWebhook(bridge, route, body, 'event-1', String(now - 301), sign(now - 301), now), /timestamp/)
    assert.deepEqual(bridge.inbox('agent', 'demo'), [first])
  } finally {
    bridge.close()
  }
})

test('signed webhook replays keep the original message and reply after reopening SQLite', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-webhook-restart-'))
  const database = join(directory, 'bridge.sqlite')
  const grants = { hook: ['demo'], agent: ['demo'] }
  const route = { sender: 'hook', project: 'demo', target: 'agent', secret: 'fixture-secret' }
  const now = 1700000000
  function receive(bridge: Bridge, text: string, timestamp: number) {
    const body = Buffer.from(JSON.stringify({ body: text }))
    const signature = createHmac('sha256', route.secret)
      .update(`${timestamp}.event-restart.`).update(body).digest('hex')
    return receiveWebhook(bridge, route, body, 'event-restart', String(timestamp), signature, timestamp)
  }

  try {
    const first = new Bridge(database, grants)
    const accepted = (() => {
      try {
        const message = receive(first, 'Build finished', now)
        const reply = first.reply('agent', message.id, 'Acknowledged', 'reply')
        return { message, reply }
      } finally {
        first.close()
      }
    })()

    const reopened = new Bridge(database, grants)
    try {
      assert.deepEqual(receive(reopened, 'Build finished', now + 600), accepted.message)
      assert.throws(() => receive(reopened, 'Different payload', now + 600), /idempotency conflict/)
      assert.deepEqual(reopened.inbox('agent', 'demo'), [accepted.message])
      assert.deepEqual(reopened.inbox('hook', 'demo'), [accepted.reply])
      assert.equal(accepted.reply.conversation, accepted.message.conversation)
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
