import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

const run = z.object({
  runId: z.string().min(1),
  status: z.enum(['queued', 'running', 'waiting_human', 'completed', 'stopped', 'failed']),
  output: z.object({ text: z.string(), truncated: z.boolean() }).optional(),
})

async function main() {
  const [address, bot] = process.argv.slice(2)
  const token = process.env.DSBOT_MCP_TOKEN
  const url = new URL(address)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/mcp'
    || url.username || url.password || url.search || url.hash || !bot?.trim() || !token?.trim()) {
    throw new Error('Expected a DS Bot loopback MCP URL, Bot ID, and DSBOT_MCP_TOKEN')
  }
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk

  const client = new Client({ name: 'bridge-anything', version: '1' })
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' },
    fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
  })
  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 5000 })
    if (result.isError) throw new Error('DS Bot rejected ' + name)
    return run.parse(result.structuredContent)
  }
  let runId: string | undefined
  let terminal = false
  let stopping = false
  const requestStop = () => { stopping = true }
  process.once('SIGTERM', requestStop)
  try {
    await client.connect(transport, { timeout: 5000 })
    if (stopping) return
    let current = await call('dsbot_send_to_bot', { bot, text: prompt, mode: 'task', title: 'Bridge task' })
    runId = current.runId
    const deadline = Date.now() + 120_000
    while (!stopping && Date.now() < deadline) {
      if (current.runId !== runId) throw new Error('DS Bot returned another run')
      terminal = current.status === 'completed' || current.status === 'stopped' || current.status === 'failed'
      if (current.status === 'completed') {
        const output = current.output
        if (!output?.text.trim() || output.truncated) throw new Error('DS Bot did not return a full reply')
        process.stdout.write(output.text)
        return
      }
      if (terminal || current.status === 'waiting_human') throw new Error('DS Bot task did not finish unattended')
      await delay(350)
      if (!stopping) current = await call('dsbot_get_run', { runId })
    }
    if (!stopping) throw new Error('DS Bot task exceeded the deadline')
  } finally {
    if (runId && !terminal) await call('dsbot_cancel_run', { runId }).catch(() => {})
    await client.close()
    process.removeListener('SIGTERM', requestStop)
  }
}

main().catch(() => {
  console.error('DS Bot Worker could not obtain a completed assistant reply')
  process.exitCode = 1
})
