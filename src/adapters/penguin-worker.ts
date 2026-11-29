import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const run = promisify(execFile)
const receipt = z.object({
  sessionId: z.string().min(1),
  status: z.string(),
  text: z.string().optional(),
})

async function main() {
  const [binary, prompt] = process.argv.slice(2)
  if (!binary || !isAbsolute(binary) || !prompt?.trim()) {
    throw new Error('Expected an absolute Penguin executable and a task prompt')
  }
  const pending = run(binary, ['run', '--json', '--timeout', '45s', '--message=' + prompt], {
    maxBuffer: 262_144, timeout: 55_000,
  })
  pending.child.stdin?.end()
  const { stdout } = await pending
  const result = receipt.parse(JSON.parse(stdout))
  if (result.status === 'running') {
    throw new Error('Penguin task continued after the CLI wait expired')
  }
  if (result.status !== 'completed' || !result.text?.trim()) {
    throw new Error('Penguin did not return a completed assistant reply')
  }
  process.stdout.write(result.text)
}

main().catch(error => {
  const message = error instanceof Error && error.message === 'Penguin task continued after the CLI wait expired'
    ? error.message
    : 'Penguin Worker could not obtain a completed assistant reply'
  console.error(message)
  process.exitCode = 1
})
