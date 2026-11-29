import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'

const envelope = z.object({ success: z.literal(true), data: z.unknown() })
const conversation = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]+$/) })
const accepted = z.object({ turn_id: z.string().min(1) })
const activity = z.object({
  status: z.string(),
  runtime: z.object({
    is_processing: z.boolean(),
    pending_confirmations: z.number(),
  }),
})
const history = z.object({
  items: z.array(z.object({
    backend_turn_id: z.string().nullable().optional(),
    position: z.string(),
    type: z.string(),
    status: z.string(),
    hidden: z.boolean(),
    content: z.unknown(),
  })),
})
const text = z.object({ content: z.string().trim().min(1) })

async function main() {
  const [address, provider, model] = process.argv.slice(2)
  const base = new URL(address)
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.username
    || base.password || base.href !== base.origin + '/' || !provider?.trim() || !model?.trim()) {
    throw new Error('Expected a local AionCore HTTP origin, provider ID, and model')
  }
  const api = async (path: string, body?: object) => {
    const response = await fetch(new URL(path, base), {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new Error(`AionCore returned HTTP ${response.status}`)
    return envelope.parse(await response.json()).data
  }

  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk

  const { id } = conversation.parse(await api('/api/conversations', {
    type: 'aionrs', name: 'Bridge Anything', extra: {},
    model: { provider_id: provider, model },
  }))
  const path = '/api/conversations/' + id
  const { turn_id } = accepted.parse(await api(path + '/messages', { content: prompt }))
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const session = activity.parse(await api(path))
    if (session.runtime.pending_confirmations > 0) throw new Error('AionCore requested confirmation')
    if (session.status === 'finished' && !session.runtime.is_processing) {
      const { items } = history.parse(await api(path + '/messages'))
      const reply = items.findLast(item => item.backend_turn_id === turn_id && item.position === 'left'
        && item.type === 'text' && item.status === 'finish' && !item.hidden
        && text.safeParse(item.content).success)
      if (!reply) throw new Error('AionCore did not return text for the accepted turn')
      process.stdout.write(text.parse(reply.content).content)
      return
    }
    if (!session.runtime.is_processing && session.status !== 'pending') {
      throw new Error('AionCore stopped before the turn completed')
    }
    await delay(300)
  }
  throw new Error('AionCore did not complete the turn before the deadline')
}

main().catch(() => {
  console.error('AionCore Worker could not obtain a completed assistant reply')
  process.exitCode = 1
})
