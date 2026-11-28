import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bridge } from '../src/core/bridge.ts'

const [operation, existingDirectory] = process.argv.slice(2)
if ((operation !== 'prepare' && operation !== 'check') || (operation === 'check' && !existingDirectory)) {
  throw new Error('Usage: node scripts/verify-workbuddy.mjs prepare | check <fixture-directory>')
}
const project = 'workbuddy-smoke'
const grants = { peer: [project], workbuddy: [project] }
const directory = operation === 'prepare' ? mkdtempSync(join(tmpdir(), 'bridge-workbuddy-')) : existingDirectory
const database = join(directory, 'bridge.sqlite')
const config = join(directory, 'bridge.json')
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const requestFile = join(directory, 'request.json')
const marker = 'BRIDGE_WORKBUDDY_OK'
const bridge = new Bridge(database, grants)
try {
  if (operation === 'prepare') {
    writeFileSync(config, JSON.stringify({ database, grants }))
    const request = bridge.send('peer', project, 'workbuddy', 'Reply with exactly ' + marker, 'smoke-request')
    writeFileSync(requestFile, JSON.stringify(request))
    console.log(JSON.stringify({
      directory,
      mcpServers: {
        'bridge-workbuddy-smoke': { type: 'stdio', command: process.execPath, args: [cli, 'mcp', config, 'workbuddy'] },
      },
      prompt: 'Use only the bridge-workbuddy-smoke connector. Read the workbuddy-smoke inbox and use its reply tool on message ' +
        request.id + ' with body ' + marker + ' and key smoke-reply.',
    }, null, 2))
  } else {
    const request = JSON.parse(readFileSync(requestFile, 'utf8'))
    const replies = bridge.inbox('peer', project).filter(message =>
      message.sender === 'workbuddy' && message.conversation === request.conversation)
    assert.equal(replies.length, 1, 'expected exactly one correlated WorkBuddy reply')
    assert.equal(replies[0].body, marker)
    console.log(JSON.stringify({ status: 'passed', requestId: request.id, replyId: replies[0].id }))
  }
} finally {
  bridge.close()
}
