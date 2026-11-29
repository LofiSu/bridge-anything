import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { Bridge } from '../src/core/bridge.ts'
import { runNext } from '../src/tasks/runner.ts'

test('DS Bot Worker tracks the run, saves completed output, and cancels a run waiting for a human', async t => {
  const calls: string[] = []
  let waiting = false
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer fixture') return res.writeHead(401).end()
    if (req.method !== 'POST') return res.writeHead(405).end()
    let body = ''
    for await (const chunk of req) body += chunk
    const { id, method, params } = JSON.parse(body)
    if (id === undefined) return res.writeHead(202).end()
    let result
    if (method === 'initialize') {
      result = { protocolVersion: params.protocolVersion, serverInfo: { name: 'DS Bot', version: 'fixture' }, capabilities: { tools: {} } }
    } else {
      calls.push(params.name)
      const runId = 'fixture-run'
      if (params.name === 'dsbot_send_to_bot') {
        assert.deepEqual(params.arguments, { bot: 'fixture-bot', text: 'Fixture prompt', mode: 'task', title: 'Bridge task' })
        result = { content: [], structuredContent: { runId, status: 'queued' } }
      } else {
        assert.deepEqual(params.arguments, { runId })
        const status = params.name === 'dsbot_cancel_run' ? 'stopped' : waiting ? 'waiting_human' : 'completed'
        result = { content: [], structuredContent: { runId, status, output: { text: 'DS Bot reply', truncated: false } } }
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }))
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const grants = { peer: ['demo'], 'ds-bot': ['demo'] }
  const bridge = new Bridge(':memory:', grants, ['ds-bot'])
  t.after(() => bridge.close())
  const targets = new Map([['ds-bot', {
    command: process.execPath, cwd: process.cwd(), timeoutMs: 5000,
    args: [fileURLToPath(new URL('../src/adapters/dsbot-worker.ts', import.meta.url)),
      `http://127.0.0.1:${address.port}/mcp`, 'fixture-bot'],
    env: { DSBOT_MCP_TOKEN: 'fixture' },
  }]])
  const task = bridge.delegate('peer', 'demo', 'ds-bot', 'Fixture prompt', 'completed')
  await runNext(bridge.tasks, targets)
  assert.equal(bridge.taskStatus('peer', task.id).result, 'DS Bot reply')
  assert.deepEqual(calls, ['dsbot_send_to_bot', 'dsbot_get_run'])

  waiting = true
  const blocked = bridge.delegate('peer', 'demo', 'ds-bot', 'Fixture prompt', 'waiting')
  await runNext(bridge.tasks, targets)
  assert.equal(bridge.taskStatus('peer', blocked.id).status, 'failed')
  assert.deepEqual(calls.slice(2), ['dsbot_send_to_bot', 'dsbot_get_run', 'dsbot_cancel_run'])
})
