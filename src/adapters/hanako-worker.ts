interface HanaSession {
  sessionId: string
  path: string
}

function runTurn(url: URL, session: HanaSession, prompt: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    let settled = false
    let streamId: string | undefined
    let hasText = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.close()
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => finish(new Error('HanaAgent turn timed out')), 90_000)
    socket.addEventListener('open', () => socket.send(JSON.stringify({
      type: 'prompt', text: prompt, sessionId: session.sessionId, sessionPath: session.path,
    })))
    socket.addEventListener('message', event => {
      try {
        const message = JSON.parse(String(event.data))
        if (message.sessionId !== session.sessionId) return
        if (typeof message.streamId === 'string') {
          streamId ??= message.streamId
          if (message.streamId !== streamId) return
        }
        if (message.type === 'error') finish(new Error('HanaAgent generation failed'))
        if (message.type === 'text_delta' && typeof message.delta === 'string') {
          hasText ||= !!message.delta.trim()
          process.stdout.write(message.delta)
        }
        if (message.type === 'turn_end') {
          finish(hasText ? undefined : new Error('HanaAgent completed without returning assistant text'))
        }
      } catch {
        finish(new Error('HanaAgent returned an invalid turn event'))
      }
    })
    socket.addEventListener('error', () => finish(new Error('HanaAgent WebSocket failed')))
    socket.addEventListener('close', () => finish(new Error('HanaAgent WebSocket closed before turn completion')))
  })
}

async function main(): Promise<void> {
  const base = new URL(process.env.HANA_API_URL ?? 'http://127.0.0.1:14500')
  const token = process.env.HANA_TOKEN
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.href !== base.origin + '/') {
    throw new Error('HANA_API_URL must be a loopback HTTP origin using 127.0.0.1')
  }
  if (!token) throw new Error('HANA_TOKEN is required')
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  const response = await fetch(new URL('/api/sessions/new-detached', base), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ memoryEnabled: false, permissionMode: 'read_only', cwd: process.cwd() }),
  })
  if (!response.ok) throw new Error(`HanaAgent session creation returned HTTP ${response.status}`)
  const session = await response.json()
  if (typeof session.sessionId !== 'string' || !session.sessionId || typeof session.path !== 'string' || !session.path) {
    throw new Error('HanaAgent did not return a session identity')
  }
  if (session.permissionMode !== 'read_only') throw new Error('HanaAgent did not confirm read-only mode')
  const socket = new URL('/ws', base)
  socket.protocol = 'ws:'
  socket.searchParams.set('token', token)
  await runTurn(socket, session, prompt)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
