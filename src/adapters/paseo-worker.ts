import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const run = promisify(execFile)
const output = z.object({ reply: z.string().trim().min(1) })
const schema = JSON.stringify(z.toJSONSchema(output, { target: 'draft-7' }))

async function main() {
  const [binary, provider, prompt] = process.argv.slice(2)
  if (!binary || !isAbsolute(binary) || !provider || !prompt) {
    throw new Error('Expected an absolute Paseo executable, provider, and prompt')
  }

  const { stdout } = await run(binary, [
    'run', '--provider', provider, '--wait-timeout', '60s',
    '--json', '--output-schema', schema, '--', prompt,
  ], { maxBuffer: 262_144, timeout: 70_000 })
  const result = output.safeParse(JSON.parse(stdout))
  if (!result.success) throw new Error('Paseo did not return a valid assistant reply')
  process.stdout.write(result.data.reply)
}

main().catch(() => {
  console.error('Paseo Worker could not obtain an assistant reply')
  process.exitCode = 1
})
