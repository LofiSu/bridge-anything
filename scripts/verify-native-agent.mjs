import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../src/core/bridge.ts'

const [target, binary] = process.argv.slice(2)
if (!['kimi', 'goose', 'qwen', 'opencode', 'dsh', 'pi', 'pi-mcp', 'hermes', 'hermes-mcp', 'grok', 'grok-acp'].includes(target) || !binary || !isAbsolute(binary)) {
  throw new Error('Usage: node scripts/verify-native-agent.mjs <kimi|goose|qwen|opencode|dsh|pi|pi-mcp|hermes|hermes-mcp|grok|grok-acp> <absolute-agent-bin>')
}
const verifyMcp = target.endsWith('-mcp')
const agent = target.replace(/-(?:mcp|acp)$/, '')
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))

const directory = mkdtempSync(join(tmpdir(), 'bridge-native-acp-'))
const profile = join(directory, 'profile')
mkdirSync(profile)
const prompt = verifyMcp ? 'Send the synthetic Bridge message, then reply BRIDGE_ACP_OK' : 'Reply BRIDGE_ACP_OK'
const messageBody = 'Native MCP fixture message'
let toolResultObserved = false
let promptObserved = false
let requests = 0
const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      object: 'list', data: [{ id: 'gpt-4o-mini', object: 'model', created: 1700000000, owned_by: 'fixture' }],
    }))
    return
  }
  req.setEncoding('utf8')
  let body = ''
  for await (const chunk of req) body += chunk
  if (agent === 'dsh' && req.method === 'POST' && req.url?.endsWith('/messages')) {
    requests++
    promptObserved ||= body.includes(prompt)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const events = [
      { type: 'message_start', message: {
        id: 'msg-fixture', type: 'message', role: 'assistant', model: JSON.parse(body).model,
        content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 0 },
      } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'BRIDGE_ACP_OK' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
      { type: 'message_stop' },
    ]
    for (const event of events) {
      res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
    }
    res.end()
    return
  }
  if (!req.url?.endsWith('/chat/completions')) {
    res.writeHead(404).end()
    return
  }
  requests++
  promptObserved ||= body.includes(prompt)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  let chunks = [[{ role: 'assistant', content: 'BRIDGE_ACP_OK' }, null], [{}, 'stop']]
  if (verifyMcp) {
    const request = JSON.parse(body)
    const tool = request.tools?.find(({ function: fn }) => fn.name.endsWith('send_message'))
    toolResultObserved ||= request.messages.some(message => message.role === 'tool' && message.tool_call_id === 'call_bridge_fixture')
    if (!toolResultObserved && tool) {
      chunks = [[{ role: 'assistant', tool_calls: [{
        index: 0, id: 'call_bridge_fixture', type: 'function',
        function: { name: tool.function.name, arguments: JSON.stringify({
          project: 'smoke', recipient: 'peer', body: messageBody, key: 'native-fixture',
        }) },
      }] }, null], [{}, 'tool_calls']]
    }
  }
  for (const [delta, finish_reason] of chunks) {
    res.write('data: ' + JSON.stringify({
      id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1700000000, model: 'gpt-4o-mini',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
})
let bridge
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1'
  if (agent === 'kimi') writeFileSync(join(profile, 'config.toml'), `default_model = "bridge-fixture"
[providers.fixture]
type = "openai"
base_url = "${endpoint}"
api_key = "fixture"
[models.bridge-fixture]
provider = "fixture"
model = "gpt-4o-mini"
max_context_size = 16000
`)
  if (agent === 'pi') {
    writeFileSync(join(profile, 'models.json'), JSON.stringify({ providers: {
      fixture: { baseUrl: endpoint, api: 'openai-completions', apiKey: 'fixture', models: [{ id: 'gpt-4o-mini' }] },
    } }))
    writeFileSync(join(profile, 'settings.json'), JSON.stringify({
      defaultProvider: 'fixture', defaultModel: 'gpt-4o-mini', defaultThinkingLevel: 'off',
    }))
  }
  if (agent === 'hermes') {
    writeFileSync(join(profile, 'config.yaml'), `model:
  default: gpt-4o-mini
  provider: custom
  base_url: ${endpoint}
  api_key: fixture
`)
  }
  if (agent === 'grok') {
    writeFileSync(join(profile, 'config.toml'), `[models]
default = "fixture"
[model.fixture]
model = "gpt-4o-mini"
base_url = "${endpoint}"
api_key = "fixture"
api_backend = "chat_completions"
context_window = 16000
`)
  }
  const env = {
    grok: { HOME: profile, GROK_HOME: profile, NO_PROXY: '127.0.0.1,localhost' },
    hermes: { HERMES_HOME: profile, NO_PROXY: '127.0.0.1,localhost' },
    pi: { HOME: profile, PI_CODING_AGENT_DIR: profile },
    kimi: { KIMI_CODE_HOME: profile, KIMI_CLI_NO_AUTO_UPDATE: '1' },
    goose: {
        GOOSE_PATH_ROOT: profile,
        GOOSE_PROVIDER: 'openai',
        GOOSE_MODEL: 'gpt-4o-mini',
        OPENAI_API_KEY: 'fixture',
        OPENAI_HOST: new URL(endpoint).origin,
        NO_PROXY: '127.0.0.1,localhost',
      },
    qwen: {
      HOME: profile,
      QWEN_CODE_HOME: profile,
      OPENAI_API_KEY: 'fixture',
      OPENAI_BASE_URL: endpoint,
      OPENAI_MODEL: 'gpt-4o-mini',
    },
    dsh: {
      DSH_HOME: profile,
      DSH_TELEMETRY_DISABLED: '1',
      DEEPSEEK_API_KEY: 'fixture',
      DEEPSEEK_BASE_URL: new URL(endpoint).origin,
      NO_PROXY: '127.0.0.1,localhost',
    },
    opencode: {
      HOME: profile,
      XDG_CONFIG_HOME: profile,
      XDG_DATA_HOME: profile,
      XDG_CACHE_HOME: profile,
      XDG_STATE_HOME: profile,
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        model: 'fixture/gpt-4o-mini',
        provider: { fixture: {
          npm: '@ai-sdk/openai-compatible',
          name: 'Fixture',
          options: { baseURL: endpoint, apiKey: 'fixture' },
          models: { 'gpt-4o-mini': { name: 'Fixture' } },
        } },
      }),
    },
  }[agent]
  const preset = { pi: 'pi', hermes: 'hermes', grok: 'grok-build' }[target]
  const args = { qwen: ['--acp'], dsh: ['--profile', 'acp'], 'grok-acp': ['--no-auto-update', 'agent', 'stdio'] }[target] ?? ['acp']
  const database = join(directory, 'bridge.sqlite')
  const config = join(directory, 'bridge.json')
  const grants = { peer: ['smoke'], [agent]: ['smoke'] }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { [agent]: {
    command: binary, cwd: directory,
    ...(preset ? { preset } : { args, promptMode: 'acp' }),
    timeoutMs: 18000, inheritEnv: [...new Set(['HOME', 'PATH', ...Object.keys(env)])],
  } } }))
  bridge = new Bridge(database, grants, [agent])
  if (verifyMcp) {
    const run = promisify(execFile)
    const options = { cwd: directory, env: { ...process.env, ...env }, timeout: 21000 }
    const serverArgs = [cli, 'mcp', config, agent]
    const registration = agent === 'pi'
      ? ['mcp', 'add', 'bridge', '--exposure', 'direct', '--', process.execPath, ...serverArgs]
      : ['mcp', 'add', 'bridge', '--command', process.execPath, '--args', ...serverArgs]
    const register = run(binary, registration, options)
    register.child.stdin.end(agent === 'hermes' ? 'y\n' : undefined)
    await register
    const turnArgs = agent === 'pi'
      ? ['--print', prompt]
      : ['chat', '--quiet', '--ignore-rules', '--max-turns', '3', '--query=' + prompt]
    const turn = run(binary, turnArgs, options)
    turn.child.stdin.end()
    const { stdout } = await turn
    assert.ok(promptObserved, 'the agent must forward the test prompt')
    assert.ok(toolResultObserved, 'the agent must return the MCP result to the model')
    assert.equal(stdout.trim().split(/\r?\n/).at(-1), 'BRIDGE_ACP_OK')
    const messages = bridge.inbox('peer', 'smoke')
    assert.equal(messages.length, 1)
    assert.equal(messages[0].sender, agent)
    assert.equal(messages[0].body, messageBody)
    console.log(JSON.stringify({ agent, requests, messageDelivered: true, toolResultObserved }))
  } else {
    const job = bridge.delegate('peer', 'smoke', agent, prompt, 'native')
    await promisify(execFile)(process.execPath, [cli, 'worker', config, '--once'], {
      env: { ...process.env, ...env }, timeout: 21000,
    })
    const finished = bridge.taskStatus('peer', job.id)
    if (finished.status !== 'succeeded') console.error(finished.result)

    const output = finished.result?.trim()
    const answer = agent === 'hermes' ? output?.split(/\r?\n/).at(-1) : output
    console.log(JSON.stringify({ agent, requests, status: finished.status, matched: answer === 'BRIDGE_ACP_OK' }))
    assert.ok(promptObserved, 'the native client must forward the test prompt')
    assert.equal(finished.status, 'succeeded')
    assert.equal(answer, 'BRIDGE_ACP_OK')
  }
} finally {
  bridge?.close()
  server.close()
  rmSync(directory, { recursive: true, force: true })
}
