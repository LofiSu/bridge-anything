import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { ClineProvider } from '../../../core/webview/ClineProvider'
import { GlobalFileNames } from '../../../shared/globalFileNames'
import { McpHub } from '../McpHub'

vi.mock('vscode', () => ({
  workspace: {
    workspaceFolders: [],
    onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
  },
  window: { showErrorMessage: vi.fn(), showInformationMessage: vi.fn(), showWarningMessage: vi.fn() },
}))

test('Zoo Code sends and replies through Bridge stdio', async () => {
  const cli = process.env.BRIDGE_CLI
  if (!cli) throw new Error('Set BRIDGE_CLI to the absolute Bridge CLI path')
  const dir = await mkdtemp(join(tmpdir(), 'bridge-zoo-'))
  const config = join(dir, 'bridge.json')
  const principals = ['zoo-code', 'peer']
  const provider = {
    ensureSettingsDirectoryExists: async () => dir,
    getState: async () => ({ mcpEnabled: true }),
    postMessageToWebview: async () => {},
    context: { extension: { packageJSON: { version: '1.0.0' } } },
  }
  let hub: McpHub | undefined
  try {
    await writeFile(config, JSON.stringify({
      database: join(dir, 'bridge.sqlite'),
      grants: { 'zoo-code': ['smoke'], peer: ['smoke'] },
    }), { mode: 0o600 })
    await writeFile(join(dir, GlobalFileNames.mcpSettings), JSON.stringify({
      mcpServers: Object.fromEntries(principals.map(principal => [principal, {
        type: 'stdio', command: process.execPath, args: [cli, 'mcp', config, principal],
      }])),
    }))
    const client = new McpHub(provider as unknown as ClineProvider)
    hub = client
    await client.waitUntilReady()
    for (const principal of principals) {
      const server = client.getServers().find(server => server.name === principal)
      expect(server?.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['send_message', 'inbox_list', 'reply']))
    }
    const call = async (principal: string, tool: string, args: Record<string, unknown>) => {
      const result = await client.callTool(principal, tool, args, 'global')
      expect(result.isError).not.toBe(true)
      const value = result.structuredContent
      expect(value).toBeDefined()
      return value!
    }
    const sent = await call('zoo-code', 'send_message', {
      project: 'smoke', recipient: 'peer', body: 'Zoo Code message', key: 'zoo-send',
    })
    expect(await call('peer', 'inbox_list', { project: 'smoke' })).toMatchObject({
      messages: [expect.objectContaining({ id: sent.id, sender: 'zoo-code' })],
    })
    const reply = await call('peer', 'reply', { id: sent.id, body: 'Zoo Code reply', key: 'zoo-reply' })
    expect(await call('zoo-code', 'inbox_list', { project: 'smoke' })).toMatchObject({
      messages: [expect.objectContaining({ id: reply.id, body: 'Zoo Code reply', conversation: sent.conversation })],
    })
  } finally {
    await hub?.dispose()
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)
