// Live check: delegate a synthetic task to the xAI API Worker and verify the persisted result.
// Usage: XAI_API_KEY=... node --experimental-transform-types scripts/verify-xai-api.mjs <model>
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../src/core/bridge.ts'
import { runNext } from '../src/tasks/runner.ts'

const model = process.argv[2]
if (!model || !process.env.XAI_API_KEY) {
  console.error('usage: XAI_API_KEY=... verify-xai-api.mjs <model>')
  process.exit(2)
}
const marker = 'BRIDGE-' + randomBytes(6).toString('hex').toUpperCase()
const directory = mkdtempSync(join(tmpdir(), 'bridge-xai-live-'))
const bridge = new Bridge(join(directory, 'bridge.sqlite'), { peer: ['smoke'], grok: ['smoke'] }, ['grok'])
try {
  const targets = new Map([['grok', {
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/adapters/xai-api-worker.ts', import.meta.url))],
    cwd: directory,
    timeoutMs: 120_000,
    env: { XAI_API_KEY: process.env.XAI_API_KEY, XAI_MODEL: model },
  }]])
  const task = bridge.delegate('peer', 'smoke', 'grok', `Reply with exactly this text and nothing else: ${marker}`, marker)
  await runNext(bridge.tasks, targets)
  const { status, result } = bridge.taskStatus('peer', task.id)
  const passed = status === 'succeeded' && String(result ?? '').includes(marker)
  console.log(JSON.stringify({ model, status, markerPersisted: passed, error: status === 'succeeded' ? undefined : result }))
  process.exitCode = passed ? 0 : 1
} finally {
  bridge.close()
  rmSync(directory, { recursive: true, force: true })
}
