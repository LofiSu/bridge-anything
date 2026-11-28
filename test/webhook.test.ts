import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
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
