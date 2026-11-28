import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { TelegramChannel, telegramBotApi } from '../src/channels/telegram.ts'
import { Bridge } from '../src/core/bridge.ts'

const [chat, user] = process.argv.slice(2)
const chatId = Number(chat)
const userId = Number(user)
const token = process.env.BRIDGE_TELEGRAM_TEST_TOKEN
if (!Number.isSafeInteger(chatId) || chatId === 0 || !Number.isSafeInteger(userId) || userId <= 0 ||
    !/^\d+:[A-Za-z0-9_-]+$/.test(token ?? '')) {
  throw new Error('Usage: BRIDGE_TELEGRAM_TEST_TOKEN=<configured token> node scripts/verify-telegram.mjs <chat-id> <user-id>')
}
const directory = mkdtempSync(join(tmpdir(), 'bridge-telegram-smoke-'))
const config = { chatId, userIds: [userId], identity: 'telegram', project: 'smoke', target: 'agent' }
const incomingMarker = 'bridge-test-' + randomUUID()
const replyMarker = 'Bridge received ' + incomingMarker
const api = telegramBotApi(token)
let updateMessageId
let sentMessage

try {
  const bridge = new Bridge(join(directory, 'bridge.sqlite'), { telegram: ['smoke'], agent: ['smoke'] })
  try {
    const channel = new TelegramChannel(bridge, config, async (method, body) => {
      const result = await api(method, body)
      if (method === 'sendMessage') sentMessage = result
      if (method !== 'getUpdates') return result
      return result.map(update => {
        const message = update.message
        if (message?.text !== incomingMarker || message.chat.id !== chatId ||
            message.from?.id !== userId || message.from.is_bot) {
          return { update_id: update.update_id }
        }
        updateMessageId = message.message_id
        return update
      })
    })
    console.log('Send this exact message in the designated Telegram test chat: ' + incomingMarker)
    const deadline = Date.now() + 120_000
    let received
    while (Date.now() < deadline) {
      await channel.tick()
      const inbox = bridge.inbox('agent', 'smoke')
      assert.ok(inbox.length <= 1, 'expected one imported message')
      if (inbox.length === 1) {
        received = inbox[0]
        break
      }
      await delay(1000)
    }
    assert.ok(received && updateMessageId, 'the designated test message did not arrive')
    assert.equal(received.body, incomingMarker)
    bridge.reply('agent', received.id, replyMarker, 'telegram-smoke-reply')
    await channel.tick()
    assert.equal(sentMessage?.text, replyMarker)
    assert.equal(sentMessage?.chat?.id, chatId)
    assert.equal(sentMessage?.reply_to_message?.message_id, updateMessageId)
    assert.equal(bridge.inbox('telegram', 'smoke').length, 0)
    console.log(JSON.stringify({ status: 'passed', incomingMessageId: updateMessageId, replyMessageId: sentMessage.message_id }))
  } finally {
    bridge.close()
  }
} finally {
  rmSync(directory, { recursive: true, force: true })
}
