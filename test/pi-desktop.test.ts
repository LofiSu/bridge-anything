import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../src/core/bridge.ts'
import { runNext } from '../src/tasks/runner.ts'

test('PI-Desktop Worker authenticates, waits for the turn, and saves the assistant reply', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'bridge-pi-desktop-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const tools: string[] = []
  let polls = 0
  let modelSelection = {}
  let onStatus: (() => void) | undefined
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer fixture') return res.writeHead(401).end()
    if (req.method === 'DELETE') return res.writeHead(204).end()
    if (req.method !== 'POST') return res.writeHead(405).end()
    let body = ''
    for await (const chunk of req) body += chunk
    const { id, method, params } = JSON.parse(body)
    if (id === undefined) return res.writeHead(202).end()
    let result
    if (method === 'initialize') {
      res.setHeader('Mcp-Session-Id', 'fixture-session')
      result = { protocolVersion: params.protocolVersion, serverInfo: { name: 'PI-Desktop', version: 'fixture' },
        capabilities: { tools: {} } }
    } else {
      const name = params.name
      tools.push(name)
      const args = params.arguments
      const replies: Record<string, () => object> = {
        pi_session_create: () => {
          assert.deepEqual(args, {
            title: 'Bridge Worker task', projectPath: realpathSync(directory), ...modelSelection,
          })
          return { session: { id: 'desktop-task' } }
        },
        pi_agent_prompt: () => {
          assert.deepEqual(args, { sessionId: 'desktop-task', content: 'Fixture prompt' })
          return {}
        },
        pi_agent_status: () => {
          onStatus?.()
          return { status: { sessionId: 'desktop-task', isRunning: Boolean(onStatus) || ++polls === 1, pendingToolConfirmations: 0 } }
        },
        pi_agent_abort: () => ({ aborted: true }),
        pi_session_get: () => ({ session: { messages: [
          { role: 'user', content: 'Fixture prompt' }, { role: 'assistant', content: 'Desktop reply' },
        ] } }),
      }
      result = { content: [], structuredContent: replies[name]() }
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }))
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const manifest = join(directory, 'mcp-control.json')
  writeFileSync(manifest, JSON.stringify({ active: true, protocol: 'streamable-http',
    url: 'http://127.0.0.1:' + address.port + '/mcp', token: 'fixture' }))
  const bridge = new Bridge(':memory:', { peer: ['demo'], 'pi-desktop': ['demo'] }, ['pi-desktop'])
  t.after(() => bridge.close())
  const task = bridge.delegate('peer', 'demo', 'pi-desktop', 'Fixture prompt', 'request')
  const targets = new Map([['pi-desktop', {
    command: process.execPath, cwd: directory, timeoutMs: 5000, stopGraceMs: 3000,
    args: [fileURLToPath(new URL('../src/adapters/pi-desktop-worker.ts', import.meta.url))],
    env: { PI_DESKTOP_MCP_MANIFEST: manifest },
  }]])
  await runNext(bridge.tasks, targets)
  assert.equal(bridge.taskStatus('peer', task.id).status, 'succeeded')
  assert.equal(bridge.taskStatus('peer', task.id).result, 'Desktop reply')
  assert.deepEqual(tools, ['pi_session_create', 'pi_agent_prompt', 'pi_agent_status', 'pi_agent_status', 'pi_session_get'])
  tools.length = 0
  const cancelled = bridge.delegate('peer', 'demo', 'pi-desktop', 'Fixture prompt', 'cancel')
  modelSelection = { providerId: 'fixture-provider', modelId: 'fixture-model' }
  targets.get('pi-desktop')!.args.push('fixture-provider', 'fixture-model')
  onStatus = () => { bridge.cancelTask('peer', cancelled.id) }
  await runNext(bridge.tasks, targets)
  assert.equal(bridge.taskStatus('peer', cancelled.id).status, 'cancelled')
  assert.equal(tools.at(-1), 'pi_agent_abort')
})
