import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Bridge } from '../src/core/bridge.ts'

const [database, project, peer, bot] = process.argv.slice(2)
if (!database || !project || !peer || !bot || peer === bot) {
  throw new Error('Usage: node scripts/verify-grok-bot.mjs <database> <project> <peer> <bot>')
}
const endpoint = new URL(process.env.BRIDGE_GROK_ROUTINE_URL ?? '')
const token = process.env.BRIDGE_GROK_ROUTINE_KEY
if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || !token) {
  throw new Error('An HTTPS routine URL and routine key are required')
}

const bridge = new Bridge(database, { [peer]: [project], [bot]: [project] })
try {
  const marker = 'bridge-grok-smoke-' + randomUUID()
  const request = bridge.send(peer, project, bot, 'Reply to this message with exactly ' + marker, marker)
  let response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ project, messageId: request.id }),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new Error('Grok Bot routine webhook request failed')
  }
  await response.body?.cancel()
  if (response.status !== 200) throw new Error('Grok Bot routine returned HTTP ' + response.status)

  const deadline = Date.now() + 120_000
  let matched = false
  poll: while (Date.now() < deadline) {
    let cursor
    do {
      const page = bridge.inboxPage(peer, project, 100, cursor)
      const reply = page.messages.find(message =>
        message.sender === bot && message.conversation === request.conversation && message.body.trim() === marker)
      if (reply) {
        console.log(JSON.stringify({ status: 'passed', requestId: request.id, replyId: reply.id }))
        matched = true
        break poll
      }
      cursor = page.nextCursor
    } while (cursor)
    await delay(1000)
  }
  if (!matched) throw new Error('Routine accepted the request, but no matching Bridge reply arrived')
} finally {
  bridge.close()
}
