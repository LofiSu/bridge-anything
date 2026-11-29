import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const editions = ['vscode', 'vscode-insiders', 'vscodium']
const directory = mkdtempSync(join(tmpdir(), 'bridge-vscode-'))
const config = join(directory, 'bridge.json')
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const clients = new Map()
try {
  const grants = Object.fromEntries(editions.map(edition => [edition, ['smoke']]))
  writeFileSync(config, JSON.stringify({ database: 'bridge.sqlite', grants }))
  for (const edition of editions) {
    const file = join(directory, edition + '.mcp.json')
    writeFileSync(file, JSON.stringify({ mcpServers: { bridge: {
      type: 'stdio', command: process.execPath, args: [cli, 'mcp', config, edition],
    } } }))
    const { mcpServers: { bridge } } = JSON.parse(readFileSync(file, 'utf8'))
    const client = new Client({ name: edition + '-fixture', version: '1' })
    clients.set(edition, client)
    await client.connect(new StdioClientTransport({ ...bridge, stderr: 'ignore' }))
    const { tools } = await client.listTools()
    for (const name of ['send_message', 'inbox_list', 'reply']) {
      assert.ok(tools.some(tool => tool.name === name), name)
    }
  }
  for (const [index, sender] of editions.entries()) {
    const recipient = editions[(index + 1) % editions.length]
    const sent = await clients.get(sender).callTool({ name: 'send_message', arguments: {
      project: 'smoke', recipient, body: 'VS Code routing fixture', key: 'request',
    } })
    assert.equal(sent.structuredContent?.sender, sender)
    const inbox = await clients.get(recipient).callTool({ name: 'inbox_list', arguments: { project: 'smoke' } })
    assert.ok(inbox.structuredContent?.messages.some(message => message.id === sent.structuredContent.id))
    const reply = await clients.get(recipient).callTool({ name: 'reply', arguments: {
      id: sent.structuredContent.id, body: 'VS Code reply fixture', key: 'reply',
    } })
    assert.equal(reply.structuredContent?.sender, recipient)
    assert.equal(reply.structuredContent?.conversation, sent.structuredContent.conversation)
    console.log(sender + ' → ' + recipient + ': ' + reply.structuredContent.id)
  }
} finally {
  await Promise.allSettled([...clients.values()].map(client => client.close()))
  rmSync(directory, { recursive: true, force: true })
}
