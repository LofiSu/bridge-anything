import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const run = promisify(execFile)
const completed = z.object({
  threadId: z.string().min(1),
  runId: z.string().min(1),
  status: z.literal('completed'),
  reply: z.string().trim().min(1),
})

async function main() {
  const [binary, provider, model] = process.argv.slice(2)
  if (!binary || !isAbsolute(binary)) throw new Error('Expected an absolute T3 Code executable path')

  if ((provider !== undefined || model !== undefined)
    && (!provider?.trim() || !model?.trim() || provider.startsWith('-') || model.startsWith('-'))) {
    throw new Error('Expected a T3 provider ID and model slug together')
  }

  const args = ['thread', 'start', '.', '-', '--title', 'Bridge Anything', '--wait', '--json']
  if (provider && model) args.push('--provider', provider, '--model', model)
  const job = run(binary, args,
    { timeout: 240_000, maxBuffer: 1_048_576 })
  const stop = () => { job.child.kill('SIGTERM') }
  const input = job.child.stdin
  input?.on('error', () => {}) // An early CLI failure can close the pipe.
  if (input) process.stdin.pipe(input)
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    const { stdout } = await job
    const reply = completed.parse(JSON.parse(stdout)).reply
    process.stdout.write(reply)
  } finally {
    if (input) process.stdin.unpipe(input)
    process.stdin.pause()
    process.removeListener('SIGTERM', stop)
    process.removeListener('SIGINT', stop)
  }
}

main().catch(() => {
  console.error('T3 Code Worker could not obtain a completed assistant reply')
  process.exitCode = 1
})
