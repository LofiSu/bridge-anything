import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

const manifest = z.object({
  active: z.literal(true), protocol: z.literal('streamable-http'), url: z.url(), token: z.string().min(1),
})
const createdSession = z.object({ session: z.object({ id: z.string().min(1) }) })
const runtimeStatus = z.object({
  status: z.object({ sessionId: z.string(), isRunning: z.boolean(), pendingToolConfirmations: z.number() }),
})
const transcript = z.object({ session: z.object({ messages: z.array(z.object({
  role: z.string(), content: z.string(),
})) }) })

async function main() {
  const [providerId, modelId, extra] = process.argv.slice(2)
  if (extra !== undefined || ((providerId !== undefined || modelId !== undefined)
    && (!providerId?.trim() || !modelId?.trim()))) {
    throw new Error('Expected a PI-Desktop provider ID and model ID together')
  }
  const path = process.env.PI_DESKTOP_MCP_MANIFEST
  if (!path) throw new Error('PI_DESKTOP_MCP_MANIFEST is required')
  const connection = manifest.parse(JSON.parse(await readFile(path, 'utf8')))
  const url = new URL(connection.url)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
      url.username || url.password || url.pathname !== '/mcp' || url.search || url.hash) {
    throw new Error('PI-Desktop control endpoint must be loopback HTTP')
  }
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk

  const client = new Client({ name: 'bridge-anything', version: '1' })
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: 'Bearer ' + connection.token }, redirect: 'error' },
    fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
  })
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 5000 })
    if (result.isError) throw new Error('PI-Desktop rejected ' + name)
    return result.structuredContent
  }

  let sessionId: string | undefined
  let completed = false
  let stopping = false
  const requestStop = () => { stopping = true }
  process.once('SIGTERM', requestStop)
  try {
    await client.connect(transport, { timeout: 5000 })
    if (stopping) return
    const created = await call('pi_session_create', {
      title: 'Bridge Worker task', projectPath: process.cwd(),
      ...(providerId && modelId ? { providerId, modelId } : {}),
    })
    sessionId = createdSession.parse(created).session.id
    if (stopping) return
    await call('pi_agent_prompt', { sessionId, content: prompt })
    const deadline = Date.now() + 60_000
    while (!stopping && Date.now() < deadline) {
      const { status } = runtimeStatus.parse(await call('pi_agent_status', { sessionId }))
      if (status.sessionId !== sessionId) throw new Error('PI-Desktop returned another session')
      if (stopping) return
      if (status.pendingToolConfirmations > 0) throw new Error('PI-Desktop is waiting for approval')
      if (!status.isRunning) {
        const { session } = transcript.parse(await call('pi_session_get', { id: sessionId, messageLimit: 20 }))
        if (stopping) return
        const answer = session.messages.findLast(message => message.role === 'assistant' && message.content.trim())
        if (answer) {
          completed = true
          process.stdout.write(answer.content)
          return
        }
      }
      await delay(500)
    }
    if (stopping) return
    throw new Error('PI-Desktop did not return an assistant reply before the deadline')
  } finally {
    if (sessionId && !completed) await call('pi_agent_abort', { sessionId }).catch(() => {})
    await transport.terminateSession().catch(() => {})
    await client.close()
    process.removeListener('SIGTERM', requestStop)
  }
}

main().catch(() => {
  console.error('PI-Desktop Worker could not obtain an assistant reply')
  process.exitCode = 1
})
