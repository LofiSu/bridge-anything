import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

async function runTurn(credentialsFile: string, projectPath: string, prompt: string): Promise<string> {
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

  const sent = await request('/v1/sessions', {
    projectPath, prompt, source: 'bridge-anything', idempotencyKey: randomUUID(),
  }) as { ok?: boolean, status?: string, sessionId?: string }
  if (sent.ok !== true || sent.status !== 'turn_started' ||
    typeof sent.sessionId !== 'string' || !sent.sessionId) {
    throw new Error('Grok App did not start a new turn')
  }

  while (true) {
    const state = await request('/v1/sessions/' + encodeURIComponent(sent.sessionId)) as {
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
  const project = process.env.GROK_APP_PROJECT_PATH
  if (!credentials || !project || !isAbsolute(credentials) || !isAbsolute(project)) {
    throw new Error('GROK_APP_SESSION_API_FILE and GROK_APP_PROJECT_PATH must be absolute paths')
  }
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  process.stdout.write(await runTurn(credentials, project, prompt))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Grok App turn failed')
    process.exitCode = 1
  })
}
