import { pathToFileURL } from 'node:url'

const defaultBaseUrl = 'https://api.x.ai/v1'
const maxPrompt = 262_144

function baseUrl(value: string | undefined): URL {
  const url = new URL((value ?? defaultBaseUrl).replace(/\/*$/, '/'))
  const loopback = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === '[::1]')
  if ((url.protocol !== 'https:' && !loopback) || url.username || url.password || url.search || url.hash) {
    throw new Error('XAI_BASE_URL must be an HTTPS URL or a loopback HTTP URL without credentials')
  }
  return url
}

export async function completeWithXai(prompt: string, env: NodeJS.ProcessEnv): Promise<string> {
  const key = env.XAI_API_KEY
  const model = env.XAI_MODEL
  if (!key) throw new Error('XAI_API_KEY is required')
  if (!model || !/^[A-Za-z0-9._:-]{1,128}$/.test(model)) throw new Error('XAI_MODEL must name an xAI model')
  if (!prompt.trim()) throw new Error('task prompt is empty')
  if (Buffer.byteLength(prompt) > maxPrompt) throw new Error('task prompt is too large')

  const response = await fetch(new URL('chat/completions', baseUrl(env.XAI_BASE_URL)), {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({ model, stream: false, messages: [{ role: 'user', content: prompt }] }),
    redirect: 'error',
  })
  if (!response.ok) throw new Error(`xAI API returned HTTP ${response.status}`)
  const body = await response.json() as {
    choices?: Array<{ message?: { content?: unknown }, finish_reason?: unknown }>
  }
  const content = body.choices?.[0]?.message?.content
  if (typeof content !== 'string' || !content.trim()) throw new Error('xAI API returned no assistant text')
  return content
}

async function main(): Promise<void> {
  if (process.argv.length > 2) throw new Error('the xAI API worker takes no arguments')
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  process.stdout.write(await completeWithXai(prompt, process.env))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'xAI API request failed')
    process.exitCode = 1
  })
}
