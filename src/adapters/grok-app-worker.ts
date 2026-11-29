import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

type Turn = { projectPath: string, prompt: string } | { sessionId: string }

async function runTurn(credentialsFile: string, turn: Turn): Promise<string> {
  const { url, token } = JSON.parse(readFileSync(credentialsFile, 'utf8')) as { url?: string, token?: string }
  const origin = new URL(url ?? '')
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' ||
    origin.href !== origin.origin + '/' || typeof token !== 'string' || !token) {
    throw new Error('invalid Grok App loopback session configuration')
  }

  const deadline = AbortSignal.timeout(90_000)
  async function request(path: string, body?: object) {
    const response = await fetch(new URL(path, origin), {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: deadline,
    })
    if (!response.ok) throw new Error(`Grok App Session API returned HTTP ${response.status}`)
    return await response.json()
  }

  let sessionId: string
  if ('sessionId' in turn) {
    sessionId = turn.sessionId
  } else {
    const sent = await request('/v1/sessions', {
      ...turn, source: 'bridge-anything', idempotencyKey: randomUUID(),
    }) as { ok?: boolean, status?: string, sessionId?: string }
    if (sent.ok !== true || sent.status !== 'turn_started' ||
      typeof sent.sessionId !== 'string' || !sent.sessionId) {
      throw new Error('Grok App did not start a new turn')
    }
    sessionId = sent.sessionId
    if (process.connected) process.send?.({ sessionId })
  }

  while (true) {
    const state = await request('/v1/sessions/' + encodeURIComponent(sessionId)) as {
      status?: string, lastAssistantMessage?: string,
    }
    switch (state.status) {
      case 'idle':
        if (typeof state.lastAssistantMessage === 'string' && state.lastAssistantMessage.trim()) {
          return state.lastAssistantMessage
        }
        break
      case 'running':
        break
      case 'needs_input':
        throw new Error('Grok App needs input in its desktop session')
      case 'error':
        throw new Error('Grok App reported a turn error')
      default:
        throw new Error('Grok App returned an invalid session status')
    }
    await delay(300, undefined, { signal: deadline })
  }
}

async function main(): Promise<void> {
  const credentials = process.env.GROK_APP_SESSION_API_FILE
  if (!credentials || !isAbsolute(credentials)) {
    throw new Error('GROK_APP_SESSION_API_FILE must be an absolute path')
  }
  const args = process.argv.slice(2)
  if (args.length !== 0) {
    const [mode, sessionId] = args
    if (args.length !== 2 || mode !== '--read-session' || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) {
      throw new Error('expected --read-session with a Grok App session ID')
    }
    process.stdout.write(await runTurn(credentials, { sessionId }))
    return
  }
  const projectPath = process.env.GROK_APP_PROJECT_PATH
  if (!projectPath || !isAbsolute(projectPath)) {
    throw new Error('GROK_APP_PROJECT_PATH must be an absolute path')
  }
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  process.stdout.write(await runTurn(credentials, { projectPath, prompt }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Grok App turn failed')
    process.exitCode = 1
  })
}
