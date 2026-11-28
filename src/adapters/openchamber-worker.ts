import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)

async function main(): Promise<void> {
  const [cli, port, model] = process.argv.slice(2)
  if (!cli || !isAbsolute(cli) || !port || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('expected an absolute openchamber executable and a local port')
  }

  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  if (!prompt.trim() || prompt.trimStart().startsWith('/')) {
    throw new Error('OpenChamber Worker requires a nonempty prompt without a leading slash')
  }

  const common = ['--port', port, '--dir', process.cwd(), '--json']
  const options = { timeout: 90_000, maxBuffer: 256 * 1024 }
  const create = await run(cli, ['session', 'create', ...common], options)
    .catch(() => { throw new Error('OpenChamber session creation failed') })
  const created = JSON.parse(create.stdout) as { status?: string, sessionId?: string }
  if (created.status !== 'ok' || !created.sessionId || !/^ses_[A-Za-z0-9]+$/.test(created.sessionId)) {
    throw new Error('OpenChamber did not create a session')
  }

  const send = await run(cli, [
    'session', 'send', '--session', created.sessionId, '--prompt=' + prompt,
    '--wait', '--last-assistant', '--timeout', '80', ...(model ? ['--model=' + model] : []), ...common,
  ], options).catch(() => { throw new Error('OpenChamber session prompt failed') })
  const result = JSON.parse(send.stdout) as {
    status?: string, dispatchedAsCommand?: boolean, sessionStatus?: { type?: string },
    lastAssistantMessage?: { text?: string },
  }
  const text = result.lastAssistantMessage?.text
  if (result.status !== 'ok' || result.dispatchedAsCommand !== false ||
    result.sessionStatus?.type !== 'idle' || typeof text !== 'string' || !text.trim()) {
    throw new Error('OpenChamber did not return a completed assistant message')
  }
  process.stdout.write(text)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'OpenChamber task failed')
    process.exitCode = 1
  })
}
