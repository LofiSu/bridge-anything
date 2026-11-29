import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [audit, ...args] = process.argv.slice(2)
const child = spawn(process.execPath, args, { stdio: ['pipe', 'inherit', 'inherit'] })
child.once('exit', code => { process.exitCode = code ?? 1; process.stdin.destroy() })
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line)
  if (frame.method === 'tools/call') {
    const params = frame.params ?? {}
    appendFileSync(audit, JSON.stringify({
      name: params.name,
      argumentKeys: Object.keys(params.arguments ?? {}),
      nestedArgumentKeys: Object.fromEntries(Object.entries(params.arguments ?? {})
        .filter(([, value]) => value && typeof value === 'object')
        .map(([key, value]) => [key, Object.keys(value)])),
    }) + '\n')
  }
  child.stdin.write(line + '\n')
}
child.stdin.end()
