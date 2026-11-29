import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const child = spawn(process.argv[2], ['acp'], { stdio: ['pipe', 'inherit', 'inherit'] })
process.once('SIGTERM', () => child.kill('SIGTERM'))
child.once('exit', code => process.exit(code ?? 1))
for await (const line of createInterface({ input: process.stdin })) {
  // K-brain starts session MCP connections asynchronously after session/new.
  // Give the one local connector time to advertise its tools before prompting.
  if (JSON.parse(line).method === 'session/prompt') await delay(1000)
  child.stdin.write(line + '\n')
}
child.stdin.end()
