import { pathToFileURL } from 'node:url'

function waitForTurn(url: URL, threadId: string, model: string, prompt: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.close()
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => finish(new Error('Alma turn timed out')), 90_000)
    socket.addEventListener('open', () => socket.send(JSON.stringify({
      type: 'generate_response',
      data: { threadId, model, noTools: true, userMessage: { role: 'user', parts: [{ type: 'text', text: prompt }] } },
    })))
    socket.addEventListener('message', event => {
      try {
        const { type, data } = JSON.parse(String(event.data))
        if (type === 'error') finish(new Error('Alma rejected the turn request'))
        if (type === 'generation_error' && data?.threadId === threadId) finish(new Error('Alma generation failed'))
        if (type === 'thread_generating' && data?.id === threadId && data?.isGenerating === false) finish()
      } catch {
        finish(new Error('Alma returned an invalid turn event'))
      }
    })
    socket.addEventListener('error', () => finish(new Error('Alma WebSocket connection failed')))
    socket.addEventListener('close', () => finish(new Error('Alma WebSocket closed before the turn finished')))
  })
}

async function main(): Promise<void> {
  const base = new URL(process.env.ALMA_API_URL ?? 'http://127.0.0.1:23001')
  const model = process.env.ALMA_MODEL
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.href !== base.origin + '/') {
    throw new Error('ALMA_API_URL must be a loopback HTTP origin using 127.0.0.1')
  }
  if (!model?.includes(':')) throw new Error('ALMA_MODEL must be set to provider-id:model')
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  const request = async (path: string, method: string, body?: object) => {
    const response = await fetch(new URL(path, base), {
      method, body: body && JSON.stringify(body),
      headers: body && { 'content-type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) throw new Error(`Alma API returned HTTP ${response.status}`)
    return response
  }

  const created = await (await request('/api/threads', 'POST', { title: 'Bridge Worker task' })).json()
  if (typeof created.id !== 'string' || !created.id) throw new Error('Alma did not return a thread ID')
  const threadPath = '/api/threads/' + encodeURIComponent(created.id)
  try {
    const ws = new URL('/ws/threads', base)
    ws.protocol = 'ws:'
    await waitForTurn(ws, created.id, model, prompt)
    const rows = await (await request(threadPath + '/messages', 'GET')).json() as Array<{
      message?: { role: string; parts: Array<{ type: string; text?: string }> }
    }>
    const assistant = rows.findLast(row => row.message?.role === 'assistant')?.message
    const result = assistant?.parts.filter(part => part.type === 'text').map(part => part.text ?? '').join('')
    if (!result?.trim()) throw new Error('Alma completed without returning assistant text')
    process.stdout.write(result)
  } finally {
    await request(threadPath, 'DELETE').catch(() => console.error('Alma thread cleanup failed'))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
