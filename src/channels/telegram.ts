import { z } from 'zod'
import type { Bridge } from '../core/bridge.ts'

interface TelegramConfig {
  chatId: number
  userIds: readonly number[]
  identity: string
  project: string
  target: string
}

type TelegramCall = (method: string, body: Record<string, unknown>) => Promise<unknown>

const updateSchema = z.object({
  update_id: z.number().int().nonnegative(),
  message: z.object({
    message_id: z.number().int().positive(),
    chat: z.object({ id: z.number().int() }),
    from: z.object({ id: z.number().int(), is_bot: z.boolean().optional() }).optional(),
    text: z.string().optional(),
  }).optional(),
})

export function telegramBotApi(token: string): TelegramCall {
  return async (method, body) => {
    let response: Response
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
        redirect: 'error',
      })
    } catch {
      throw new Error(`Telegram ${method} request failed`)
    }
    if (!response.ok) throw new Error(`Telegram ${method} returned HTTP ${response.status}`)
    const result = z.object({ ok: z.literal(true), result: z.unknown() }).safeParse(await response.json())
    if (!result.success) throw new Error(`Telegram ${method} returned an invalid response`)
    return result.data.result
  }
}

export class TelegramChannel {
  private readonly bridge: Bridge
  private readonly config: TelegramConfig
  private readonly call: TelegramCall
  private offset = 0

  constructor(bridge: Bridge, config: TelegramConfig, call: TelegramCall) {
    this.bridge = bridge
    this.config = config
    this.call = call
  }

  async tick(): Promise<void> {
    try {
      await this.importUpdates()
    } finally {
      await this.deliverReplies()
    }
  }

  private async importUpdates(): Promise<void> {
    const { chatId, userIds, identity, project, target } = this.config
    const prefix = `telegram:${chatId}:`
    const updates = z.array(z.object({ update_id: z.number().int().nonnegative() }).passthrough())
      .parse(await this.call('getUpdates', { offset: this.offset, allowed_updates: ['message'], timeout: 1 }))
    for (const update of updates) {
      const parsed = updateSchema.safeParse(update)
      const incoming = parsed.data?.message
      if (incoming?.chat.id === chatId && incoming.from && !incoming.from.is_bot &&
          userIds.includes(incoming.from.id) && incoming.text?.trim()) {
        this.bridge.send(identity, project, target, incoming.text, `${prefix}${incoming.message_id}:${update.update_id}`)
      }
      this.offset = Math.max(this.offset, update.update_id + 1)
    }
  }

  private async deliverReplies(): Promise<void> {
    const { chatId, identity, project } = this.config
    const prefix = `telegram:${chatId}:`
    let cursor: string | null = null
    do {
      const page = this.bridge.inboxPage(identity, project, 20, cursor)
      for (const message of page.messages) {
        const origin = this.bridge.conversationOriginKey(identity, message.id)
        if (!origin?.startsWith(prefix)) continue
        const match = /^(\d+):\d+$/.exec(origin.slice(prefix.length))
        if (!match) continue
        await this.call('sendMessage', {
          chat_id: chatId,
          text: Array.from(message.body).slice(0, 4096).join(''),
          reply_parameters: { message_id: Number(match[1]) },
        })
        this.bridge.acknowledge(identity, message.id)
      }
      cursor = page.nextCursor
    } while (cursor)
  }
}
