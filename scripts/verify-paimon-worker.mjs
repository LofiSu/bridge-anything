import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [binary, python] = process.argv.slice(2)
assert.ok(binary && isAbsolute(binary), 'Pass the absolute Paimon executable path')
const run = promisify(execFile)
const dir = mkdtempSync(join(tmpdir(), 'bridge-paimon-'))
const cwd = join(dir, 'workspace')
const config = join(dir, 'bridge.json')
const database = join(dir, 'bridge.sqlite')
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const grants = { paimon: ['smoke'], peer: ['smoke'] }
const prompt = 'Perform the Bridge Paimon acceptance task'
const answer = 'Paimon completed the Bridge task'
const env = { HOME: dir, PAIMON_CONFIG_HOME: dir, PATH: process.env.PATH }
let sawPrompt = false
let receipt
const model = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    return response.writeHead(404).end()
  }
  let body = ''
  for await (const chunk of request) body += chunk
  sawPrompt ||= body.includes(prompt)
  const base = { id: 'fixture', created: 1, model: 'gpt-4o-mini' }
  const payload = JSON.parse(body)
  const tool = payload.messages.find(message => message.role === 'tool')
  if (tool) receipt = JSON.stringify(tool.content)
  const name = 'bridge_send_message'
  const send = !tool && payload.tools?.some(entry => entry.function?.name === name)
  const message = send
    ? { role: 'assistant', content: null, tool_calls: [{
      id: 'bridge-send', type: 'function', function: { name, arguments: JSON.stringify({
        recipient: 'peer', body: 'Paimon native tool delivery', key: 'acceptance-send',
      }) },
    }] }
    : { role: 'assistant', content: answer }
  const reason = send ? 'tool_calls' : 'stop'
  if (!payload.stream) {
    return response.setHeader('content-type', 'application/json').end(JSON.stringify({
      ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: reason }],
    }))
  }
  response.setHeader('content-type', 'text/event-stream')
  const first = send ? { ...message, tool_calls: [{ ...message.tool_calls[0], index: 0 }] } : message
  for (const [delta, finish_reason] of [[first, null], [{}, reason]]) {
    response.write('data: ' + JSON.stringify({
      ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
  }
  response.end('data: [DONE]\n\n')
})

let bridge
try {
  mkdirSync(cwd)
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve))
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    model: 'litellm:gpt-4o-mini',
    providers: { litellm: { api_base: 'http://127.0.0.1:' + model.address().port + '/v1', api_key: 'fixture' } },
  }))
  writeFileSync(config, JSON.stringify({ database, grants, commands: { paimon: {
    command: binary, preset: 'paimon', cwd, timeoutMs: 25_000, inheritEnv: Object.keys(env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(database, grants, ['paimon'])
  const { id } = bridge.delegate('peer', 'smoke', 'paimon', prompt, 'native')
  await run(process.execPath, [cli, 'worker', config, '--once'], { cwd, env, timeout: 30_000 })
  bridge.close()
  bridge = new Bridge(database, grants, ['paimon'])
  const task = bridge.taskStatus('peer', id)
  assert.equal(task.status, 'succeeded', JSON.stringify(task))
  assert.ok(sawPrompt, 'The configured provider did not receive the delegated task')
  assert.equal(task.result?.trim(), answer)
  console.log('PASS Native Paimon completed a delegated task and Bridge persisted its answer')
  if (python) {
    const integration = fileURLToPath(new URL('../docs/integrations/paimon_bridge.py', import.meta.url))
    const turn = run(python, [integration, process.execPath, cli, config, 'paimon', 'smoke'],
      { cwd, env, timeout: 25_000 })
    turn.child.stdin.end(prompt)
    assert.equal((await turn).stdout.trim(), answer)
    const inbox = bridge.inbox('peer', 'smoke')
    assert.equal(inbox.length, 1, receipt)
    assert.equal(inbox[0].sender, 'paimon')
    assert.equal(inbox[0].body, 'Paimon native tool delivery')
    assert.ok(receipt?.includes(inbox[0].id), 'Paimon model must receive the persisted message ID')
    console.log('PASS Paimon custom tool delivered a Bridge message and returned its persisted receipt')
  }
} finally {
  model.closeAllConnections()
  model.close()
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
