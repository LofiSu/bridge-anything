import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../src/core/bridge.ts'

const [operation, value, extra] = process.argv.slice(2)
const editions = ['workbuddy', 'workbuddy-ai', 'obsidian']
const validPrepare = operation === 'prepare' && editions.includes(value ?? 'workbuddy')
const validCheck = operation === 'check' && Boolean(value)
if (extra !== undefined || (!validPrepare && !validCheck)) {
  throw new Error('Usage: node scripts/verify-workbuddy.mjs prepare [workbuddy|workbuddy-ai|obsidian] | check <fixture-directory>')
}
const directory = operation === 'prepare' ? mkdtempSync(join(tmpdir(), 'bridge-workbuddy-')) : value
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const requestFile = join(directory, 'request.json')
const existingRequest = operation === 'check' ? JSON.parse(readFileSync(requestFile, 'utf8')) : undefined
const principal = operation === 'prepare' ? value ?? 'workbuddy' : existingRequest.recipient
assert.ok(editions.includes(principal), 'invalid desktop fixture identity')
const project = principal === 'obsidian' ? 'obsidian-smoke' : 'workbuddy-smoke'
const grants = { peer: [project], [principal]: [project] }
const connector = 'bridge-' + principal + '-smoke'
const marker = principal === 'obsidian' ? 'BRIDGEOBSIDIANOK' : 'BRIDGEWORKBUDDYOK'
const bridge = new Bridge(database, grants)
try {
  if (operation === 'prepare') {
    writeFileSync(config, JSON.stringify({ database, grants }))
    const request = bridge.send('peer', project, principal, 'Reply with exactly ' + marker, 'smoke-request')
    writeFileSync(requestFile, JSON.stringify(request))
    const registration = { command: process.execPath, args: [cli, 'mcp', config, principal] }
    if (principal !== 'obsidian') registration.type = 'stdio'
    console.log(JSON.stringify({
      directory,
      mcpServers: {
        [connector]: registration,
      },
      prompt: 'Use only the ' + connector + ' connector. Read the ' + project + ' inbox and use its reply tool on message ' +
        request.id + ' with body ' + marker + ' and key smoke-reply.',
    }, null, 2))
  } else {
    const request = existingRequest
    const replies = bridge.inbox('peer', project).filter(message =>
      message.sender === principal && message.conversation === request.conversation)
    assert.equal(replies.length, 1, 'expected exactly one correlated desktop reply')
    assert.equal(replies[0].body, marker)
    console.log(JSON.stringify({ status: 'passed', requestId: request.id, replyId: replies[0].id }))
  }
} finally {
  bridge.close()
}
