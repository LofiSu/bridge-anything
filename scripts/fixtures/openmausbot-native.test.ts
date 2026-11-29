import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { launchVerificationServer, runControlOmb } from '../scripts/control-omb.ts'

const run = promisify(execFile)
it('persists a delegated reply from the real OpenMausBot Bot API', async () => {
  const dist = process.env.BRIDGE_ACCEPTANCE_DIST
  if (!dist) throw new Error('BRIDGE_ACCEPTANCE_DIST is required')
  const { Bridge } = await import(pathToFileURL(join(dist, 'core/bridge.js')).href)
  const fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_VERSION: '2.1.284' })
  let bridge: InstanceType<typeof Bridge> | undefined
  try {
    const { url, dataDir } = fixture.info
    const { bot } = await runControlOmb(['new-bot', '--name', 'Bridge fixture', '--url', url]) as {
      bot: { id: string }
    }
    const enabled = await fetch(url + '/api/bots/' + bot.id + '/bot-api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: url },
      body: JSON.stringify({ enabled: true }),
    })
    expect(enabled.ok).toBe(true)
    const { key, url: apiUrl } = await enabled.json() as { key: string; url: string }
    expect(typeof key === 'string' && key.startsWith('bak_')).toBe(true)
    const env = {
      OPENMAUSBOT_API_URL: new URL(apiUrl).origin,
      OPENMAUSBOT_API_KEY: key,
      OPENMAUSBOT_BOT_ID: bot.id,
    }
    const grants = { peer: ['smoke'], openmausbot: ['smoke'] }
    const database = join(dataDir, 'bridge.sqlite')
    const config = join(dataDir, 'bridge.json')
    writeFileSync(config, JSON.stringify({ database, grants, commands: { openmausbot: {
      command: process.execPath, args: [join(dist, 'adapters/openmausbot-worker.js')],
      promptMode: 'stdin', cwd: dataDir, inheritEnv: Object.keys(env), timeoutMs: 95_000,
    } } }), { mode: 0o600 })
    bridge = new Bridge(database, grants, ['openmausbot'])
    const { id } = bridge.delegate('peer', 'smoke', 'openmausbot', 'Bridge integration acceptance', 'native')
    await run(process.execPath, [join(dist, 'cli.js'), 'worker', config, '--once'], {
      env: { ...process.env, ...env }, timeout: 100_000,
    })
    bridge.close()
    bridge = new Bridge(database, grants, ['openmausbot'])
    expect(bridge.taskStatus('peer', id)).toMatchObject({
      status: 'succeeded', result: 'hello from fake claude',
    })
  } finally {
    bridge?.close()
    await fixture.close()
  }
}, 180_000)

it('discovers and calls Bridge message tools through a regular OpenMausBot turn', async () => {
  const dist = process.env.BRIDGE_ACCEPTANCE_DIST
  if (!dist) throw new Error('BRIDGE_ACCEPTANCE_DIST is required')
  const { Bridge } = await import(pathToFileURL(join(dist, 'core/bridge.js')).href)
  const body = 'Message from a native OpenMausBot turn'
  const grants = { openmausbot: ['smoke'], peer: ['smoke'] }
  const fixture = await launchVerificationServer({
    ...process.env,
    FAKE_CLAUDE_VERSION: '2.1.284',
    FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{
      server: 'bridge', name: 'send_message',
      input: { project: 'smoke', recipient: 'peer', body, key: 'native-send' },
    }]),
  })
  let bridge: InstanceType<typeof Bridge> | undefined
  try {
    const { url, dataDir } = fixture.info
    const config = join(dataDir, 'bridge-mcp.json')
    const database = join(dataDir, 'bridge-mcp.sqlite')
    writeFileSync(config, JSON.stringify({ database, grants }), { mode: 0o600 })
    const api = async (method: string, path: string, body?: object) => {
      const response = await fetch(url + path, {
        method, headers: { 'content-type': 'application/json', origin: url },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      const result = await response.json()
      expect(response.ok, JSON.stringify(result)).toBe(true)
      return result
    }
    await api('POST', '/api/mcp/servers', {
      name: 'bridge', command: process.execPath,
      args: [join(dist, 'cli.js'), 'mcp', config, 'openmausbot'],
    })
    await api('PATCH', '/api/mcp/servers/bridge', { enabled: true })
    const probe = await api('POST', '/api/mcp/servers/bridge/test')
    expect(probe.ok).toBe(true)
    const report = JSON.stringify(probe)
    for (const tool of ['send_message', 'inbox_list', 'reply']) {
      expect(report).toContain(tool)
    }
    const { bot } = await api('POST', '/api/bots', { name: 'Bridge MCP fixture' })
    bridge = new Bridge(database, grants)
    await api('POST', '/api/bots/' + bot.id + '/messages', {
      threadId: bot.threadId, text: 'Send a message via Bridge', sendId: 'bridge-native-send-0001',
    })
    const inbox = bridge
    await expect.poll(() => inbox.inbox('peer', 'smoke'), { timeout: 45_000 }).toMatchObject([
      { sender: 'openmausbot', recipient: 'peer', body },
    ])
  } finally {
    bridge?.close()
    await fixture.close()
  }
}, 90_000)
