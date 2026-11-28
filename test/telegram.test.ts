import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Bridge } from '../src/core/bridge.ts'
import { TelegramChannel } from '../src/channels/telegram.ts'

test('Telegram imports authorized messages once and replies to the original message', async () => {
  const bridge = new Bridge(':memory:', { telegram: ['demo'], agent: ['demo'] })
  const calls: { method: string; body: Record<string, unknown> }[] = []
  const updates = [
    { update_id: 1, message: { message_id: 7, chat: { id: -42 }, from: { id: 4 }, text: 'Question' } },
    { update_id: 2, message: { message_id: 8, chat: { id: -42 }, from: { id: 99 }, text: 'Unauthorized' } },
  ]
  const call = async (method: string, body: Record<string, unknown>) => {
    calls.push({ method, body })
    return method === 'getUpdates' ? updates : { message_id: 11 }
  }
  const config = { chatId: -42, userIds: [4], identity: 'telegram', project: 'demo', target: 'agent' }
  try {
    await new TelegramChannel(bridge, config, call).tick()
    const channel = new TelegramChannel(bridge, config, call)
    await channel.tick()
    const inbox = bridge.inbox('agent', 'demo')
    assert.equal(inbox.length, 1)
    const reply = bridge.reply('agent', inbox[0].id, 'Answer', 'answer')
    await channel.tick()
    assert.deepEqual(calls.filter(call => call.method === 'sendMessage').map(call => call.body), [
      { chat_id: -42, text: 'Answer', reply_parameters: { message_id: 7 } },
    ])
    assert.equal(bridge.inbox('telegram', 'demo').some(message => message.id === reply.id), false)
  } finally {
    bridge.close()
  }
})

test('Telegram retries an undelivered reply after reopening the database', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-telegram-retry-'))
  const database = join(directory, 'bridge.sqlite')
  const grants = { telegram: ['demo'], agent: ['demo'] }
  const config = { chatId: 42, userIds: [4], identity: 'telegram', project: 'demo', target: 'agent' }
  const update = { update_id: 1, message: { message_id: 7, chat: { id: 42 }, from: { id: 4 }, text: 'Question' } }
  const attempts: Record<string, unknown>[] = []
  let pollingFailed = false
  const call = async (method: string, body: Record<string, unknown>) => {
    if (method === 'getUpdates') {
      if (pollingFailed) throw new Error('temporary polling failure')
      return body.offset === 0 ? [update] : []
    }
    assert.equal(method, 'sendMessage')
    attempts.push(body)
    if (attempts.length === 1) throw new Error('temporary delivery failure')
    return { message_id: 11 }
  }
  try {
    let replyId: string
    const first = new Bridge(database, grants)
    try {
      const channel = new TelegramChannel(first, config, call)
      await channel.tick()
      const [message] = first.inbox('agent', 'demo')
      replyId = first.reply('agent', message.id, 'Answer', 'answer').id
      await assert.rejects(channel.tick(), /temporary delivery failure/)
      assert.equal(first.inbox('telegram', 'demo')[0]?.id, replyId)
    } finally {
      first.close()
    }
    const reopened = new Bridge(database, grants)
    try {
      const channel = new TelegramChannel(reopened, config, call)
      pollingFailed = true
      await assert.rejects(channel.tick(), /temporary polling failure/)
      assert.equal(reopened.inbox('telegram', 'demo').some(message => message.id === replyId), false)
      pollingFailed = false
      await channel.tick()
      assert.equal(reopened.inbox('agent', 'demo').length, 1)
      assert.equal(reopened.inbox('telegram', 'demo').some(message => message.id === replyId), false)
      assert.deepEqual(attempts, Array.from({ length: 2 }, () => ({
        chat_id: 42, text: 'Answer', reply_parameters: { message_id: 7 },
      })))
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
