import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const run = promisify(execFile)
const conversation = z.object({ conversation_id: z.string().regex(/^[a-zA-Z0-9_-]+$/) })
const message = z.object({ type: z.string(), text: z.string().optional(), end_of_turn: z.boolean() })

async function main() {
  const [binary, socket] = process.argv.slice(2)
  if (!binary || !isAbsolute(binary) || !socket || !isAbsolute(socket)) {
    throw new Error('Expected absolute paths to the Shelley executable and socket')
  }
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk

  const command = ['client', '-url', 'unix://' + socket]
  const started = await run(binary, [...command, 'chat', '-ephemeral', '-no-tools',
    '-disable-notifications', '-cwd', process.cwd(), '-p=' + prompt],
  { timeout: 60_000, maxBuffer: 262_144 })
  const { conversation_id } = conversation.parse(JSON.parse(started.stdout))
  const { stdout } = await run(binary, [...command, 'read', conversation_id],
    { timeout: 5000, maxBuffer: 262_144 })
  const reply = stdout.trim().split('\n').map(line => message.parse(JSON.parse(line)))
    .findLast(row => row.type === 'agent' && row.end_of_turn && row.text?.trim())
  if (!reply?.text) throw new Error('Shelley completed without an assistant reply')
  process.stdout.write(reply.text)
}

main().catch(() => {
  console.error('Shelley Worker could not obtain an assistant reply')
  process.exitCode = 1
})
