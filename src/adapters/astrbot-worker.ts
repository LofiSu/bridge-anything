import { pathToFileURL } from 'node:url'

const maxStreamBytes = 4 * 1024 * 1024
const maxOutputBytes = 262_144

export async function runAstrBotTurn(base: URL, key: string, username: string, prompt: string): Promise<string> {
  if (base.username || base.password || base.href !== base.origin + '/' ||
    (base.protocol !== 'https:' && !(base.protocol === 'http:' && base.hostname === '127.0.0.1'))) {
    throw new Error('ASTRBOT_API_URL must be an HTTPS or 127.0.0.1 HTTP origin')
  }
  const response = await fetch(new URL('/api/v1/chat', base), {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ username, message: prompt, enable_streaming: false }),
    redirect: 'error',
    signal: AbortSignal.timeout(90_000),
  })
  if (!response.ok) throw new Error(`AstrBot API returned HTTP ${response.status}`)
  if (!response.body || response.headers.get('content-type')?.split(';')[0] !== 'text/event-stream') {
    throw new Error('AstrBot did not return a chat event stream')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let outputBytes = 0
  let pending = ''
  const text: string[] = []
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      bytes += chunk.value.byteLength
      if (bytes > maxStreamBytes) throw new Error('AstrBot event stream limit exceeded')
      pending += decoder.decode(chunk.value, { stream: true })
      for (let frame = /\r?\n\r?\n/.exec(pending); frame; frame = /\r?\n\r?\n/.exec(pending)) {
        const data = pending.slice(0, frame.index).split(/\r?\n/)
          .filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n')
        pending = pending.slice(frame.index + frame[0].length)
        if (!data) continue
        const event = JSON.parse(data) as { type?: string, chain_type?: string, data?: unknown }
        if (event.type === 'error') throw new Error('AstrBot reported a turn error')
        if (event.type === 'end') {
          const result = text.join('')
          if (!result.trim()) throw new Error('AstrBot completed without returning assistant text')
          return result
        }
        if (event.type === 'plain' && typeof event.data === 'string' &&
          (!event.chain_type || event.chain_type === 'plain')) {
          outputBytes += Buffer.byteLength(event.data)
          if (outputBytes > maxOutputBytes) throw new Error('AstrBot output limit exceeded')
          text.push(event.data)
        }
      }
    }
    throw new Error('AstrBot stream closed before the turn finished')
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function main(): Promise<void> {
  const key = process.env.ASTRBOT_API_KEY
  const username = process.env.ASTRBOT_USERNAME
  if (!key || !username?.trim()) throw new Error('ASTRBOT_API_KEY and ASTRBOT_USERNAME are required')
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  const base = new URL(process.env.ASTRBOT_API_URL ?? 'http://127.0.0.1:6185')
  process.stdout.write(await runAstrBotTurn(base, key, username, prompt))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'AstrBot request failed')
    process.exitCode = 1
  })
}
