import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'

const maxResponseBytes = 262_144
const threadId = z.string().min(1).max(256)
const completed = z.object({ thread: threadId, reply: z.string().trim().min(1) })
const pending = z.object({ thread: threadId, status: z.enum(['working', 'needs_approval']) })

async function readJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('OpenMausBot returned no response body')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let length = 0
  let text = ''
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      length += chunk.value.byteLength
      if (length > maxResponseBytes) throw new Error('OpenMausBot response limit exceeded')
      text += decoder.decode(chunk.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function runOpenMausBotTurn(base: URL, key: string, botId: string, prompt: string): Promise<string> {
  if (base.username || base.password || base.href !== base.origin + '/' ||
    (base.protocol !== 'https:' && !(base.protocol === 'http:' && base.hostname === '127.0.0.1'))) {
    throw new Error('OPENMAUSBOT_API_URL must be an HTTPS or 127.0.0.1 HTTP origin')
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(botId)) throw new Error('Invalid OpenMausBot bot ID')
  if (!prompt.trim() || prompt.length > 20_000) throw new Error('OpenMausBot requires a prompt of at most 20,000 characters')
  const endpoint = new URL('/hooks/api/bots/' + botId + '/messages', base)
  const signal = AbortSignal.timeout(90_000)
  const headers = { authorization: 'Bearer ' + key, 'content-type': 'application/json' }
  let response = await fetch(endpoint, {
    method: 'POST', headers, body: JSON.stringify({ message: prompt, wait: 30 }),
    redirect: 'error', signal,
  })
  let thread: string | undefined
  for (;;) {
    if (response.status !== 200 && response.status !== 202) {
      await response.body?.cancel()
      throw new Error('OpenMausBot API returned HTTP ' + response.status)
    }
    const payload = await readJson(response)
    if (response.status === 200) {
      const result = completed.parse(payload)
      if (thread && thread !== result.thread) throw new Error('OpenMausBot changed the reply thread')
      return result.reply
    }
    const result = pending.parse(payload)
    if (thread && thread !== result.thread) throw new Error('OpenMausBot changed the pending thread')
    if (result.status === 'needs_approval') throw new Error('OpenMausBot turn requires approval in the app')
    thread = result.thread
    endpoint.searchParams.set('thread', thread)
    await delay(7_000, undefined, { signal })
    response = await fetch(endpoint, { headers, redirect: 'error', signal })
  }
}

async function main(): Promise<void> {
  const { OPENMAUSBOT_API_URL, OPENMAUSBOT_API_KEY, OPENMAUSBOT_BOT_ID } = process.env
  if (!OPENMAUSBOT_API_URL || !OPENMAUSBOT_API_KEY || !OPENMAUSBOT_BOT_ID) {
    throw new Error('OPENMAUSBOT_API_URL, OPENMAUSBOT_API_KEY and OPENMAUSBOT_BOT_ID are required')
  }
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) {
    prompt += chunk
    if (prompt.length > 20_000) throw new Error('OpenMausBot prompt limit exceeded')
  }
  const base = new URL(OPENMAUSBOT_API_URL)
  process.stdout.write(await runOpenMausBotTurn(base, OPENMAUSBOT_API_KEY, OPENMAUSBOT_BOT_ID, prompt))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'OpenMausBot request failed')
    process.exitCode = 1
  })
}
