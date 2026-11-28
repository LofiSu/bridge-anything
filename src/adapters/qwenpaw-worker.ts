import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

async function runTurn(origin: URL, prompt: string): Promise<string> {
  if (origin.href !== origin.origin + '/' ||
    (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && origin.hostname === '127.0.0.1'))) {
    throw new Error('QWENPAW_API_URL must be an HTTPS or 127.0.0.1 HTTP origin')
  }
  const token = process.env.QWENPAW_API_TOKEN
  const signal = AbortSignal.timeout(90_000)
  async function request(path: string, body?: object) {
    const response = await fetch(new URL(path, origin), {
      method: body ? 'POST' : 'GET',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal,
    })
    if (!response.ok) throw new Error(`QwenPaw Task API returned HTTP ${response.status}`)
    return await response.json()
  }

  const endpoint = '/api/console/chat/task'
  const sessionId = 'bridge-' + randomUUID()
  const started = await request(endpoint, {
    input: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    session_id: sessionId,
    timeout: 80,
  }) as { task_id?: string }
  if (typeof started.task_id !== 'string' || !/^task-[a-zA-Z0-9-]+$/.test(started.task_id)) {
    throw new Error('QwenPaw did not return a task ID')
  }

  while (true) {
    const state = await request(endpoint + '/' + started.task_id) as {
      status?: string,
      result?: { status?: string, session_id?: string, output?: Array<{
        type?: string, role?: string, content?: Array<{ type?: string, text?: string }>,
      }> },
    }
    if (state.status === 'finished') {
      const result = state.result
      if (result?.status !== 'completed' || result.session_id !== sessionId) {
        throw new Error('QwenPaw did not complete the task')
      }
      const final = result.output?.findLast(message => message.role === 'assistant' && message.type === 'message')
      const text = final?.content?.filter(part => part.type === 'text' && typeof part.text === 'string')
        .map(part => part.text).join('')
      if (!text?.trim()) throw new Error('QwenPaw did not return assistant text')
      return text
    }
    if (state.status !== 'running') throw new Error('QwenPaw returned an invalid task status')
    await delay(300, undefined, { signal })
  }
}

async function main(): Promise<void> {
  const origin = new URL(process.env.QWENPAW_API_URL ?? 'http://127.0.0.1:8088')
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  process.stdout.write(await runTurn(origin, prompt))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'QwenPaw task failed')
    process.exitCode = 1
  })
}
