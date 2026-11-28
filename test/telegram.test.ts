import assert from 'node:assert/strict'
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
