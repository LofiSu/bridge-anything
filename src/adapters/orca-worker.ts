import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { z } from 'zod'

const run = promisify(execFile)
const launch = z.object({
  ok: z.literal(true),
  result: z.object({
    outcome: z.object({ kind: z.literal('structured'), sessionId: z.string().regex(/^[\w-]+$/) }),
    prompt: z.object({ outcome: z.literal('journaled') }),
  }),
})
const transcript = z.object({
  ok: z.literal(true),
  result: z.object({
    orcaSessionId: z.string(),
    source: z.literal('chat'),
    state: z.string().optional(),
    limited: z.boolean(),
    entries: z.array(z.object({
      kind: z.string(), role: z.string().optional(), text: z.string().optional(),
      pending: z.boolean().optional(), shortened: z.boolean().optional(),
    })),
  }),
})

async function main() {
  const [binary, agent] = process.argv.slice(2)
  if (!binary || !isAbsolute(binary) || !agent || !/^[a-z][a-z0-9-]*$/.test(agent)) {
    throw new Error('Expected an absolute Orca executable path and an Agent ID')
  }
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk

  const options = { timeout: 10_000, maxBuffer: 1_048_576 }
  const started = await run(binary, ['agent', 'launch', '--environment', 'local',
    '--agent', agent, '--worktree=path:' + process.cwd(), '--surface', 'chat',
    '--prompt=' + prompt, '--json'], options)
  const { sessionId } = launch.parse(JSON.parse(started.stdout)).result.outcome
  const address = 'orca_session_id:' + sessionId
  const deadline = Date.now() + 240_000

  while (Date.now() < deadline) {
    const { stdout } = await run(binary, ['agent', 'read', address, '--environment', 'local',
      '--limit', '100', '--json'], options)
    const result = transcript.parse(JSON.parse(stdout)).result
    if (result.orcaSessionId !== sessionId && result.orcaSessionId !== address) {
      throw new Error('Orca returned another session')
    }
    if (result.entries.some(entry => entry.kind === 'error' || entry.pending)) {
      throw new Error('Orca turn failed or requires interaction')
    }
    if (result.state === 'done') {
      const reply = result.entries.findLast(entry => entry.kind === 'message'
        && entry.role === 'assistant' && entry.text?.trim())
      if (!reply?.text || reply.shortened) throw new Error('Orca completed without a complete assistant reply')
      process.stdout.write(reply.text)
      return
    }
    await delay(1000)
  }
  throw new Error('Orca did not confirm completion')
}

main().catch(() => {
  console.error('Orca Worker could not obtain a completed assistant reply')
  process.exitCode = 1
})
