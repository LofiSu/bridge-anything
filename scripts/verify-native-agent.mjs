import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, chmodSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { cliPreset } from '../src/adapters/cli-presets.ts'
import { Bridge } from '../src/core/bridge.ts'

const [target, binary, profileOption] = process.argv.slice(2)
if (!['kimi', 'kimi-mcp', 'goose', 'goose-mcp', 'qwen', 'qwen-mcp', 'opencode', 'opencode-mcp', 'opencode-acp-mcp', 'deveco-acp-mcp', 'dsh', 'dsh-mcp', 'dsh-acp-mcp', 'pi', 'pi-mcp', 'hermes', 'hermes-mcp', 'hermes-acp-mcp', 'grok', 'grok-acp', 'grok-mcp', 'gemini', 'gemini-mcp', 'codebuddy', 'codebuddy-mcp', 'cline', 'cline-mcp', 'zcode', 'zcode-mcp', 'crush', 'crush-mcp', 'vibe', 'vibe-acp', 'vibe-acp-mcp', 'vibe-acp-inbox', 'vibe-mcp', 'copilot-acp', 'copilot-mcp', 'copilot-memory', 'openclaw', 'openclaw-mcp', 'jcode', 'jcode-mcp', 'stepcode-mcp', 'mimocode-mcp', 'mimocode-acp-mcp', 'prime-agent', 'prime-agent-acp', 'prime-agent-acp-mcp', 'kigi-mcp'].includes(target) || !binary || !isAbsolute(binary)) {
  throw new Error('Usage: node scripts/verify-native-agent.mjs <kimi|kimi-mcp|goose|goose-mcp|qwen|qwen-mcp|opencode|opencode-mcp|opencode-acp-mcp|deveco-acp-mcp|dsh|dsh-mcp|dsh-acp-mcp|pi|pi-mcp|hermes|hermes-mcp|hermes-acp-mcp|grok|grok-acp|grok-mcp|gemini|gemini-mcp|codebuddy|codebuddy-mcp|cline|cline-mcp|zcode|zcode-mcp|crush|crush-mcp|vibe|vibe-acp|vibe-acp-mcp|vibe-acp-inbox|vibe-mcp|copilot-acp|copilot-mcp|copilot-memory|openclaw|openclaw-mcp|jcode|jcode-mcp|stepcode-mcp|mimocode-mcp|mimocode-acp-mcp|prime-agent|prime-agent-acp|prime-agent-acp-mcp|kigi-mcp> <absolute-agent-bin> [--named-profile|--grok-app]')
}
const stepWorkerMcp = target === 'stepcode-mcp'
const mimoWorkerMcp = target === 'mimocode-mcp'
const workerMcp = stepWorkerMcp || mimoWorkerMcp
const verifyInbox = target === 'vibe-acp-inbox'
const verifyMemory = target === 'copilot-memory'
const verifyMcp = target.endsWith('-mcp') || verifyMemory || verifyInbox
const sessionMcp = target.endsWith('-acp-mcp') || verifyInbox
const agent = (target === 'deveco-acp-mcp' ? 'opencode-acp-mcp' : target).replace(/-(?:acp-inbox|acp-mcp|mcp|acp|memory)$/, '')
const namedHermes = agent === 'hermes' && profileOption === '--named-profile'
const grokApp = agent === 'grok' && profileOption === '--grok-app' && target !== 'grok-acp'
if (profileOption && !namedHermes && !grokApp) throw new Error('invalid profile option for this target')
const profileArgs = namedHermes ? ['--profile', 'bridgefixture'] : []
const principal = namedHermes ? 'hermes-profile' : grokApp ? 'grok-app' : target === 'deveco-acp-mcp' ? 'deveco' : agent
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))

const directory = mkdtempSync(join(tmpdir(), 'bridge-native-acp-'))
const profile = grokApp ? join(directory, 'grok-app', 'agent-home') : join(directory, 'profile')
mkdirSync(profile, { recursive: true })
const workerPrompt = target === 'copilot-acp'
  ? '--version is literal input.\n中文任务内容\nReply BRIDGE_ACP_OK'
  : (['crush', 'zcode'].includes(agent) || target === 'vibe')
    ? '--version is literal input. Reply BRIDGE_ACP_OK'
    : 'Reply BRIDGE_ACP_OK'
const prompt = verifyInbox ? 'Read the synthetic inbox, then reply BRIDGE_ACP_OK' : verifyMemory ? 'Save the synthetic Bridge memory, then reply BRIDGE_ACP_OK' : verifyMcp ? 'Send the synthetic Bridge message, then reply BRIDGE_ACP_OK' : workerPrompt
const messageBody = 'Native MCP fixture message'
let toolResultObserved = false
let sessionToolResult
let primeDirectBridgeTools = false
let inboxMessage
let promptObserved = false
let requests = 0
const server = createServer(async (req, res) => {
  if (stepWorkerMcp && req.method === 'GET' && req.url?.startsWith('/v1/models')) {
    const model = { id: 'step-3.7-flash', object: 'model' }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(
      { object: 'list', data: [model] },
    ))
    return
  }
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      object: 'list', data: [{ id: 'gpt-4o-mini', object: 'model', created: 1700000000, owned_by: 'fixture' }],
    }))
    return
  }
  req.setEncoding('utf8')
  let body = ''
  for await (const chunk of req) body += chunk
  if (agent === 'gemini' && req.method === 'POST' && req.url?.includes(':streamGenerateContent')) {
    requests++
    promptObserved ||= body.includes(prompt)
    let parts = [{ text: 'BRIDGE_ACP_OK' }]
    if (verifyMcp) {
      const request = JSON.parse(body)
      const tool = request.tools?.flatMap(group => group.functionDeclarations ?? [])
        .find(({ name }) => /send[_-]message$/.test(name))
      toolResultObserved ||= request.contents.some(content =>
        content.parts.some(part => part.functionResponse?.name === tool?.name && part.functionResponse))
      if (tool && !toolResultObserved) {
        parts = [{ functionCall: { name: tool.name, args: {
          project: 'smoke', recipient: 'peer', body: messageBody, key: 'native-fixture',
        } } }]
      }
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' + JSON.stringify({
      candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 },
    }) + '\n\n')
    return
  }
  if (['dsh', 'codebuddy'].includes(agent) && req.method === 'POST' && req.url?.endsWith('/messages')) {
    requests++
    promptObserved ||= body.includes(prompt)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const request = JSON.parse(body)
    const tool = verifyMcp && request.tools?.find(({ name }) => /send[_-]message$/.test(name))
    if (verifyMcp) {
      const toolResult = request.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
        .find(part => part.type === 'tool_result' && part.tool_use_id === 'call_bridge_fixture')
      toolResultObserved ||= Boolean(toolResult)
      if (sessionMcp) sessionToolResult ??= toolResult?.content
    }
    const toolCall = tool && !toolResultObserved
    const events = [
      { type: 'message_start', message: {
        id: 'msg-fixture', type: 'message', role: 'assistant', model: request.model,
        content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 0 },
      } },
      { type: 'content_block_start', index: 0, content_block: toolCall
        ? { type: 'tool_use', id: 'call_bridge_fixture', name: tool.name, input: {} }
        : { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: toolCall
        ? { type: 'input_json_delta', partial_json: JSON.stringify({
          project: 'smoke', recipient: 'peer', body: messageBody, key: 'native-fixture',
        }) }
        : { type: 'text_delta', text: 'BRIDGE_ACP_OK' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: toolCall ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 3 } },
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
  promptObserved ||= body.includes(JSON.stringify(prompt).slice(1, -1))
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  let chunks = [[{ role: 'assistant', content: 'BRIDGE_ACP_OK' }, null], [{}, 'stop']]
  if (verifyMcp) {
    const request = JSON.parse(body)
    const tools = request.tools?.map(tool => tool.function.name) ?? []
    if (agent === 'prime-agent') primeDirectBridgeTools ||= tools.some(name => name.includes('bridge'))
    const directTool = tools.find(name => (verifyMemory ? /memory_put$/ : /send[_-]message$/).test(name))
    const lookup = request.messages.find(message => message.tool_call_id === 'call_bridge_lookup')
    const input = verifyMemory
      ? { project: 'smoke', key: 'native-fixture', value: messageBody, expectedVersion: 0 }
      : { project: 'smoke', recipient: 'peer', body: messageBody, key: 'native-fixture' }
    const lookupText = Array.isArray(lookup?.content)
      ? lookup.content.map(part => part.text).join(' ')
      : lookup?.content ?? ''
    const deferredTool = lookupText.match(/[a-zA-Z0-9_-]*bridge[a-zA-Z0-9_-]*send[_-]message/)?.[0]
    const deferred = {
      mimocode: ['mcp_tool_search', { query: 'bridge send_message' },
        'mcp_tool_use', { name: deferredTool, arguments: input }],
      qwen: ['tool_search', { query: 'select:mcp__bridge__send_message' },
        'tool_call', { name: deferredTool, arguments: input }],
      codebuddy: ['ToolSearch', { tool_names: ['mcp__bridge__send_message'] },
        'DeferExecuteTool', { toolName: deferredTool, params: input }],
      grok: ['search_tool', { query: 'bridge send_message' },
        'use_tool', { tool_name: deferredTool, tool_input: input }],
    }[agent === 'kigi' ? 'grok' : agent]
    const toolName = directTool ?? (deferredTool ? deferred?.[2] : tools.find(name => name === deferred?.[0]))
    const toolInput = directTool ? input : deferredTool ? deferred?.[3] : deferred?.[1]
    const callId = directTool || deferredTool ? 'call_bridge_fixture' : 'call_bridge_lookup'
    if (sessionMcp || workerMcp || agent === 'kigi') {
      sessionToolResult ??= request.messages.find(message =>
        message.role === 'tool' && message.tool_call_id === 'call_bridge_fixture')?.content
    }
    toolResultObserved ||= request.messages.some(message =>
      message.role === 'tool' && (agent === 'openclaw'
        ? JSON.stringify(message.content).includes(messageBody)
        : message.tool_call_id === 'call_bridge_fixture' &&
          (agent !== 'vibe' || String(message.content).includes(messageBody))))
    if (agent === 'vibe') {
      const details = request.messages.find(message => message.tool_call_id === 'call_vibe_details')
      const method = verifyInbox ? 'inbox_list' : 'send_message'
      const functionName = 'mcp_bridge.' + method
      const [name, args, id] = !lookup
        ? ['search_tool_functions', { mode: 'best_match', query: method + ' bridge message' }, 'call_bridge_lookup']
        : !details && lookupText.includes(functionName)
          ? ['search_tool_functions', { mode: 'details', functions: [functionName] }, 'call_vibe_details']
          : details && String(details.content).includes(functionName)
            ? ['run_typescript', {
              code: 'async function main() { return await tools.' + functionName + '(' + JSON.stringify(verifyInbox ? { project: 'smoke' } : input) + '); }',
            }, 'call_bridge_fixture']
            : []
      if (!toolResultObserved && !sessionToolResult && name && tools.includes(name)) {
        chunks = [[{ role: 'assistant', tool_calls: [{
          index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) },
        }] }, null], [{}, 'tool_calls']]
      }
    } else if (!toolResultObserved && toolName && (!lookup || deferredTool)) {
      chunks = [[{ role: 'assistant', tool_calls: [{
        index: 0, id: callId, type: 'function',
        function: { name: toolName, arguments: JSON.stringify(toolInput) },
      }] }, null], [{}, 'tool_calls']]
    }
  }
  for (const [delta, finish_reason] of chunks) {
    res.write('data: ' + JSON.stringify({
      id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1700000000, model: 'gpt-4o-mini',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
  }
  if (agent === 'vibe') {
    res.write('data: ' + JSON.stringify({
      id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1700000000, model: 'gpt-4o-mini',
      choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
    }) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
})
let bridge
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1'
  if (agent === 'vibe') writeFileSync(join(profile, 'config.toml'), `active_model = "fixture"
enable_telemetry = false

[[providers]]
name = "fixture"
api_base = "${endpoint}"
api_style = "openai"
backend = "generic"

[[models]]
name = "gpt-4o-mini"
provider = "fixture"
alias = "fixture"
${sessionMcp ? '\n[tools."mcp_bridge.send_message"]\npermission = "always"\n' : ''}
`)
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
    if (namedHermes) {
      await promisify(execFile)(binary, ['profile', 'create', 'bridgefixture', '--no-alias', '--no-skills'], {
        cwd: directory, env: { ...process.env, HERMES_HOME: profile }, timeout: 18000,
      })
    }
    const hermesConfig = namedHermes ? join(profile, 'profiles', 'bridgefixture') : profile
    writeFileSync(join(hermesConfig, 'config.yaml'), `model:
  default: gpt-4o-mini
  provider: custom
  base_url: ${endpoint}
  api_key: fixture
`)
  }
  if (agent === 'gemini') {
    const settingsDir = join(profile, '.gemini')
    mkdirSync(settingsDir)
    writeFileSync(join(settingsDir, 'settings.json'), JSON.stringify({
      security: { auth: { selectedType: 'gemini-api-key' } },
    }))
  }
  if (agent === 'grok' || agent === 'kigi') {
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
  if (agent === 'cline') {
    await promisify(execFile)(binary, ['auth', 'openai', '--apikey', 'fixture',
      '--modelid', 'gpt-4o-mini', '--baseurl', endpoint, '--config', profile], {
      cwd: directory, env: { ...process.env, HOME: profile, CLINE_DIR: profile }, timeout: 18000,
    })
  }
  const zcodeConfig = join(profile, '.zcode', 'cli')
  const zcodeProvider = join(profile, 'fixture-provider.json')
  if (agent === 'zcode') {
    mkdirSync(zcodeConfig, { recursive: true })
    writeFileSync(zcodeProvider, JSON.stringify({
      schemaVersion: 1,
      config: {
        providerConfigRules: { providerRules: [{
          providerId: 'fixture', providerName: 'Fixture', config: {
            group: 'standard-personal', access: { type: 'api-key', apiKey: 'fixture' },
            api: { type: 'openai-chat-completions', baseUrl: endpoint },
            personalModelIds: ['gpt-4o-mini'],
          },
        }] },
        modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
        defaultModelSelection: { providerId: 'fixture', modelId: 'gpt-4o-mini' },
      },
    }))
  }
  const crushArgs = ['run', '--quiet', '--model', 'fixture/gpt-4o-mini', '--small-model', 'fixture/gpt-4o-mini']
  const zcodeArgs = ['--mode', 'plan', '--no-color', '--prompt']
  const openclawConfig = join(profile, 'openclaw.json')
  const openclawArgs = ['agent', '--local', '--agent', 'main', '--json', '--timeout', '25', '--message']
  const jcodeArgs = ['--no-update', '--quiet', '--provider-profile', 'fixture']
  const jcodeRun = ['run', '--json', '--']
  const env = {
    jcode: {
      HOME: profile, XDG_CONFIG_HOME: join(profile, '.config'),
      JCODE_NO_TELEMETRY: '1', NO_PROXY: '127.0.0.1,localhost',
    },
    openclaw: {
      HOME: profile, OPENCLAW_STATE_DIR: profile, OPENCLAW_CONFIG_PATH: openclawConfig,
      NO_PROXY: '127.0.0.1,localhost',
    },
    copilot: {
      HOME: profile, COPILOT_HOME: join(profile, '.copilot'),
      COPILOT_PROVIDER_BASE_URL: endpoint, COPILOT_PROVIDER_TYPE: 'openai',
      COPILOT_PROVIDER_API_KEY: 'fixture', COPILOT_MODEL: 'gpt-4o-mini',
      NO_PROXY: '127.0.0.1,localhost',
    },
    vibe: {
      HOME: profile, VIBE_HOME: profile, NO_PROXY: '127.0.0.1,localhost',
      PYTHON_KEYRING_BACKEND: 'keyring.backends.null.Keyring',
    },
    crush: {
      HOME: profile, XDG_CONFIG_HOME: join(profile, 'config'), XDG_DATA_HOME: join(profile, 'data'),
      XDG_CACHE_HOME: join(profile, 'cache'), TMPDIR: profile,
    },
    stepcode: { HOME: profile, STEP_BASE_URL: endpoint, STEP_API_KEY: 'fixture', NO_PROXY: '127.0.0.1,localhost' },
    zcode: {
      HOME: profile, ZCODE_DATA_BASE_DIR: join(profile, '.zcode'),
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: zcodeProvider,
      ZCODE_LOG_DIR: join(profile, 'logs'),
    },
    cline: { HOME: profile, CLINE_DIR: profile, NO_PROXY: '127.0.0.1,localhost' },
    codebuddy: {
      HOME: profile,
      CODEBUDDY_CONFIG_DIR: profile,
      CODEBUDDY_API_KEY: 'fixture',
      CODEBUDDY_MODEL: 'gpt-4o-mini',
      CODEBUDDY_BASE_URL: new URL(endpoint).origin,
      NO_PROXY: '127.0.0.1,localhost',
    },
    gemini: {
      HOME: profile,
      GEMINI_CLI_HOME: profile,
      GEMINI_CLI_TRUST_WORKSPACE: 'true',
      GEMINI_API_KEY: 'fixture',
      GOOGLE_GEMINI_BASE_URL: new URL(endpoint).origin,
      NO_PROXY: '127.0.0.1,localhost',
    },
    kigi: { HOME: profile, KIGI_SHARE_DIR: profile, KIGI_AUTO_UPDATE: '0', NO_PROXY: '127.0.0.1,localhost' },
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
    'prime-agent': { HOME: profile, PRIME_AGENT_CODING_AGENT_DIR: join(profile, 'agent'), NO_PROXY: '127.0.0.1,localhost' },
    mimocode: {
      HOME: profile, XDG_CONFIG_HOME: profile, XDG_DATA_HOME: profile,
      XDG_CACHE_HOME: profile, XDG_STATE_HOME: profile, NO_PROXY: '127.0.0.1,localhost',
    },
    opencode: {
      HOME: profile,
      XDG_CONFIG_HOME: profile,
      XDG_DATA_HOME: profile,
      XDG_CACHE_HOME: profile,
      XDG_STATE_HOME: profile,
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        model: 'fixture/gpt-4o-mini',
        ...(sessionMcp ? { permission: { '*': 'deny', bridge_send_message: 'allow' } } : {}),
        provider: { fixture: {
          npm: '@ai-sdk/openai-compatible',
          name: 'Fixture',
          options: { baseURL: endpoint, apiKey: 'fixture' },
          models: { 'gpt-4o-mini': { name: 'Fixture' } },
        } },
      }),
    },
  }[agent]
  if (target === 'deveco-acp-mcp') {
    env.DEVECO_CONFIG_DIR = profile
    const settings = JSON.parse(env.OPENCODE_CONFIG_CONTENT)
    Object.assign(settings.provider.fixture.models['gpt-4o-mini'], {
      id: 'gpt-4o-mini', tool_call: true, limit: { context: 16000, output: 1000 },
    })
    writeFileSync(join(profile, 'deveco.jsonc'), JSON.stringify(settings))
    delete env.OPENCODE_CONFIG_CONTENT
  }
  const preset = { 'prime-agent': 'prime-agent', 'mimocode-mcp': 'mimocode', pi: 'pi', hermes: 'hermes', grok: 'grok-build', gemini: 'gemini', codebuddy: 'codebuddy', cline: 'cline', crush: 'crush', zcode: 'zcode', vibe: 'vibe', openclaw: 'openclaw', jcode: 'jcode' }[target]
  const args = agent === 'prime-agent'
    ? ['--mode', 'acp', '--offline', '--daemon-socket', join(directory, 'prime.sock')]
    : { 'copilot-acp': ['--acp', '--disable-builtin-mcps'], 'vibe-acp': [], 'vibe-acp-mcp': [], 'vibe-acp-inbox': [], qwen: ['--acp'], dsh: ['--profile', 'acp'], 'dsh-acp-mcp': ['--profile', 'acp'], 'grok-acp': ['--no-auto-update', 'agent', 'stdio'] }[target] ?? ['acp']
  const separateProject = workerMcp || agent === 'mimocode'
  const project = separateProject ? join(directory, 'project') : directory
  if (separateProject) mkdirSync(project)
  const timeoutMs = separateProject ? 65_000 : agent === 'hermes' || agent === 'openclaw' ? 45000 : 18000
  const database = join(directory, 'bridge.sqlite')
  const config = join(directory, 'bridge.json')
  const grants = { peer: ['smoke'], [principal]: ['smoke'] }
  writeFileSync(config, JSON.stringify({ database, grants, commands: { [principal]: {
    command: binary, cwd: project,
    ...(stepWorkerMcp ? {
      args: ['--print', '--no-session', '--tools', 'bridge__send_message', '--tool-override', 'bridge__send_message=allow'],
      promptMode: 'stdin',
    } : namedHermes && !sessionMcp ? {
      args: [...profileArgs, ...cliPreset('hermes').args, '--query'],
      promptMode: 'argument',
    } : preset ? { preset } : { args: [...profileArgs, ...args], promptMode: 'acp' }),
    ...(sessionMcp ? { acpMcpServers: [{ name: 'bridge', command: process.execPath,
      args: [cli, 'mcp', config, principal] }] } : {}),
    timeoutMs, inheritEnv: [...new Set(['HOME', 'PATH', ...Object.keys(env)])],
  } } }))
  if (agent === 'crush') {
    writeFileSync(join(directory, 'crush.json'), JSON.stringify({
      providers: { fixture: {
        name: 'Fixture', type: 'completions', base_url: endpoint, api_key: 'fixture',
        models: [{ id: 'gpt-4o-mini', name: 'Fixture', context_window: 16000, default_max_tokens: 1000 }],
      } },
      models: {
        large: { provider: 'fixture', model: 'gpt-4o-mini' },
        small: { provider: 'fixture', model: 'gpt-4o-mini' },
      },
      options: { disable_metrics: true },
      ...(verifyMcp ? {
        mcp: { bridge: { type: 'stdio', command: process.execPath, args: [cli, 'mcp', config, principal] } },
        permissions: { allowed_tools: ['mcp_bridge_send_message'] },
      } : {}),
    }))
  }
  if (agent === 'openclaw') {
    writeFileSync(openclawConfig, JSON.stringify({
      models: { mode: 'replace', providers: { fixture: {
        baseUrl: endpoint, apiKey: 'fixture', api: 'openai-completions',
        models: [{ id: 'gpt-4o-mini', name: 'Fixture', contextWindow: 128000, maxTokens: 4096 }],
      } } },
      agents: { defaults: { workspace: join(directory, 'workspace'), model: { primary: 'fixture/gpt-4o-mini' } } },
      ...(verifyMcp ? {
        mcp: { servers: { bridge: { transport: 'stdio', command: process.execPath, args: [cli, 'mcp', config, principal] } } },
        tools: { allow: ['bridge__send_message'] },
      } : {}),
    }))
  }
  if (agent === 'jcode') {
    await promisify(execFile)(binary, [
      '--no-update', 'provider', 'add', 'fixture', '--base-url', endpoint,
      '--model', 'gpt-4o-mini', '--no-api-key', '--set-default',
    ], { cwd: directory, env: { PATH: process.env.PATH, ...env }, timeout: timeoutMs })
  }
  if (agent === 'prime-agent') {
    const agentDir = env.PRIME_AGENT_CODING_AGENT_DIR
    mkdirSync(agentDir)
    writeFileSync(join(agentDir, 'models.json'), JSON.stringify({
      providers: { fixture: { baseUrl: endpoint, apiKey: 'synthetic-fixture',
        api: 'openai-completions', models: [{ id: 'gpt-4o-mini', name: 'Fixture' }] } },
    }))
    writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({
      defaultProvider: 'fixture', defaultModel: 'gpt-4o-mini',
    }))
  }
  bridge = new Bridge(database, grants, [principal])
  if (verifyInbox) inboxMessage = bridge.send('peer', 'smoke', principal, messageBody, 'seed')
  if (agent === 'mimocode') {
    writeFileSync(join(project, 'mimocode.json'), JSON.stringify({
      model: 'fixture/gpt-4o-mini',
      provider: { fixture: { npm: '@ai-sdk/openai-compatible', name: 'Fixture',
        options: { baseURL: endpoint, apiKey: 'fixture' },
        models: { 'gpt-4o-mini': { name: 'Fixture' } },
      } },
      ...(mimoWorkerMcp ? { mcp: { bridge: { type: 'local', command: [process.execPath, cli, 'mcp', config, principal] } } } : {}),
      permission: { '*': 'deny', bridge_send_message: 'allow' },
    }))
  }
  if (stepWorkerMcp) {
    await promisify(execFile)(binary, ['mcp', 'add', 'bridge', '--', process.execPath, cli, 'mcp', config, principal], {
      cwd: project, env: { PATH: process.env.PATH, ...env }, timeout: timeoutMs,
    })
  }
  if (verifyMcp && !sessionMcp && !workerMcp) {
    const run = promisify(execFile)
    const inherited = ['copilot', 'openclaw', 'jcode'].includes(agent) ? { PATH: process.env.PATH } : process.env
    const options = { cwd: directory, env: { ...inherited, ...env }, timeout: timeoutMs + 3000 }
    const serverArgs = [cli, 'mcp', config, principal]
    const registration = {
      pi: ['--exposure', 'direct', '--', process.execPath, ...serverArgs],
      hermes: ['--command', process.execPath, '--args', ...serverArgs],
      grok: ['--scope', 'user', '--', process.execPath, ...serverArgs],
    }[agent === 'kigi' ? 'grok' : agent]
    if (agent === 'jcode') {
      const settings = join(profile, '.jcode')
      mkdirSync(settings, { recursive: true })
      writeFileSync(join(settings, 'mcp.json'), JSON.stringify({
        mcpServers: { bridge: { command: process.execPath, args: serverArgs } },
      }))
    } else if (agent === 'copilot') {
      await run(binary, ['mcp', 'add', 'bridge', '--', process.execPath, ...serverArgs], options)
    } else if (agent === 'vibe') {
      appendFileSync(join(profile, 'config.toml'), [
        '', '[[mcp_servers]]', 'name = "bridge"', 'transport = "stdio"',
        'command = ' + JSON.stringify(process.execPath), 'args = ' + JSON.stringify(serverArgs), '',
      ].join('\n'))
    } else if (agent === 'zcode') {
      writeFileSync(join(zcodeConfig, 'config.json'), JSON.stringify({
        features: { mcp: true, subagent: false, memory: false, skill: false },
        mcp: { servers: { bridge: { type: 'stdio', command: process.execPath, args: serverArgs } } },
      }))
    } else if (agent === 'dsh') {
      writeFileSync(join(directory, 'bridge.patch.yml'), JSON.stringify([{ insert: [{
        id: 'bridge-anything', name: '@deepseek-ai/dsh-mcp-client', config: {
          serverName: 'bridge', transport: 'stdio', command: process.execPath, args: serverArgs,
        },
      }] }]))
    } else if (agent === 'cline') {
      const settings = join(profile, 'data', 'settings')
      mkdirSync(settings, { recursive: true })
      writeFileSync(join(settings, 'cline_mcp_settings.json'), JSON.stringify({
        mcpServers: { bridge: { command: process.execPath, args: serverArgs, autoApprove: ['send_message'] } },
      }))
    } else if (agent === 'codebuddy') {
      writeFileSync(join(profile, 'settings.json'), JSON.stringify({
        permissions: { allow: ['DeferExecuteTool', 'mcp__bridge__send_message'] },
      }))
    } else if (agent === 'kimi') {
      writeFileSync(join(profile, 'mcp.json'), JSON.stringify({
        mcpServers: { bridge: { command: process.execPath, args: serverArgs } },
      }))
    } else if (agent === 'opencode') {
      options.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
        ...JSON.parse(env.OPENCODE_CONFIG_CONTENT),
        mcp: { bridge: { type: 'local', command: [process.execPath, ...serverArgs] } },
        permission: { '*': 'deny', 'bridge_send_message': 'allow' },
      })
    } else if (agent === 'gemini') {
      writeFileSync(join(profile, '.gemini', 'settings.json'), JSON.stringify({
        security: { auth: { selectedType: 'gemini-api-key' } },
        mcpServers: { bridge: {
          command: process.execPath, args: serverArgs, trust: true, includeTools: ['send_message'],
        } },
      }))
    } else if (agent === 'qwen') {
      const settingsDir = join(profile, '.qwen')
      mkdirSync(settingsDir)
      writeFileSync(join(settingsDir, 'settings.json'), JSON.stringify({
        mcpServers: { bridge: {
          command: process.execPath, args: serverArgs, includeTools: ['send_message'],
        } },
      }))
    } else if (registration) {
      const register = run(binary, [...profileArgs, 'mcp', 'add', 'bridge', ...registration], options)
      register.child.stdin.end(agent === 'hermes' ? 'y\n' : undefined)
      await register
    }
    const gooseExtension = 'bridge:' + [process.execPath, ...serverArgs].map(arg => JSON.stringify(arg)).join(' ')
    const turnArgs = {
      jcode: [...jcodeArgs, '--mcp-tools', 'eager', ...jcodeRun, prompt],
      openclaw: [...openclawArgs, prompt],
      copilot: ['--silent', '--disable-builtin-mcps', '--allow-tool', verifyMemory ? 'bridge(memory_put)' : 'bridge(send_message)', '--prompt', prompt],
      vibe: ['--auto-approve', '--prompt', prompt],
      crush: [...crushArgs, prompt],
      zcode: [...zcodeArgs, prompt],
      pi: ['--print', prompt],
      dsh: ['--profile', 'headless', '--patch', join(directory, 'bridge.patch.yml'), '-'],
      cline: ['--plan', '--', prompt],
      codebuddy: ['--print', '--output-format', 'text', '--strict-mcp-config',
        '--mcp-config', JSON.stringify({ mcpServers: { bridge: { command: process.execPath, args: serverArgs } } }),
        '--allowedTools', 'DeferExecuteTool,mcp__bridge__send_message'],
      goose: ['run', '--no-session', '--no-profile', '--with-extension', gooseExtension, '--text', prompt],
      kimi: ['--output-format', 'text', '--prompt=' + prompt],
      opencode: ['run', prompt],
      qwen: ['--output-format', 'text', '--allowed-mcp-server-names=bridge', '--allowed-tools=mcp__bridge__send_message'],
      gemini: ['--output-format', 'text', '--prompt', prompt],
      hermes: ['chat', '--quiet', '--ignore-rules', '--max-turns', '3', '--query=' + prompt],
      kigi: ['--output-format', 'plain', '--allow', 'MCPTool(bridge__send_message)', '--single=' + prompt],
      grok: ['--no-auto-update', '--output-format', 'plain', '--allow', 'MCPTool(bridge__send_message)', '--single=' + prompt],
    }[agent]
    const turn = run(binary, [...profileArgs, ...turnArgs], options)
    turn.child.stdin.end(['qwen', 'codebuddy', 'dsh'].includes(agent) ? prompt : undefined)
    const { stdout } = await turn
    assert.ok(promptObserved, 'the agent must forward the test prompt')
    assert.ok(toolResultObserved, 'the agent must return the MCP result to the model')
    const lastLine = stdout.trim().split(/\r?\n/).at(-1)
    if (agent === 'openclaw') assert.equal(JSON.parse(stdout).payloads[0].text, 'BRIDGE_ACP_OK')
    else if (agent === 'jcode') assert.equal(JSON.parse(stdout).text, 'BRIDGE_ACP_OK')
    else if (agent === 'goose') assert.ok(lastLine?.endsWith('BRIDGE_ACP_OK'))
    else assert.equal(agent === 'kimi' ? lastLine?.replace(/^• /, '') : lastLine, 'BRIDGE_ACP_OK')
    if (verifyMemory) {
      const entry = bridge.getMemory('peer', 'smoke', 'native-fixture')
      assert.equal(entry?.value, messageBody)
      assert.equal(entry?.version, 1)
      console.log(JSON.stringify({ agent, principal, requests, sharedMemoryVerified: true, toolResultObserved }))
    } else {
      const messages = bridge.inbox('peer', 'smoke')
      assert.equal(messages.length, 1)
      assert.equal(messages[0].sender, principal)
      assert.equal(messages[0].body, messageBody)
      if (agent === 'kigi') assert.ok(JSON.stringify(sessionToolResult)?.includes(messages[0].id))
      console.log(JSON.stringify({ agent, principal, requests, messageDelivered: true, toolResultObserved }))
    }
  } else {
    const job = bridge.delegate('peer', 'smoke', principal, prompt, 'native')
    await promisify(execFile)(process.execPath, [cli, 'worker', config, '--once'], {
      env: { ...process.env, ...env }, timeout: timeoutMs + 3000,
    })
    const finished = bridge.taskStatus('peer', job.id)
    if (finished.status !== 'succeeded') console.error(finished.result)

    const output = finished.result?.trim()
    const answer = agent === 'openclaw' && finished.status === 'succeeded' ? JSON.parse(output).payloads[0].text
      : agent === 'jcode' && finished.status === 'succeeded' ? JSON.parse(output).text
      : agent === 'hermes' ? output?.split(/\r?\n/).at(-1) : output
    console.log(JSON.stringify({ agent, principal, requests, status: finished.status, matched: answer === 'BRIDGE_ACP_OK' }))
    assert.ok(promptObserved, 'the native client must forward the test prompt')
    assert.equal(finished.status, 'succeeded')
    assert.equal(answer, 'BRIDGE_ACP_OK')
    if (verifyInbox) {
      assert.match(String(sessionToolResult), /Tool execution denied by approval callback/)
      assert.match(String(sessionToolResult), /tools\.mcp_bridge\.inbox_list/)
      assert.ok(!String(sessionToolResult).includes(inboxMessage.id))
      assert.deepEqual(bridge.inbox(principal, 'smoke'), [inboxMessage])
      console.log(JSON.stringify({ connectorDiscovered: true, readDenied: true }))
    } else if (target === 'vibe-acp-mcp') {
      assert.match(String(sessionToolResult), /Tool execution denied by approval callback/)
      assert.equal(bridge.inbox('peer', 'smoke').length, 0)
      console.log(JSON.stringify({ connectorDiscovered: true, writeDenied: true }))
    } else if (target === 'prime-agent-acp-mcp') {
      assert.equal(primeDirectBridgeTools, false)
      assert.equal(bridge.inbox('peer', 'smoke').length, 0)
      console.log(JSON.stringify({ sessionConnectorAccepted: true, directBridgeTools: false }))
    } else if (sessionMcp || workerMcp) {
      assert.ok(toolResultObserved, 'the agent must return the MCP result to the model')
      const messages = bridge.inbox('peer', 'smoke')
      assert.equal(messages.length, 1)
      assert.equal(messages[0].sender, principal)
      assert.equal(messages[0].body, messageBody)
      assert.ok(JSON.stringify(sessionToolResult)?.includes(messages[0].id))
      console.log(JSON.stringify({ messageId: messages[0].id, toolResultObserved }))
    }
  }
} finally {
  bridge?.close()
  server.close()
  if (agent === 'vibe') {
    // Vibe makes its extracted plugin directories read-only.
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o700)
    }
  }
  rmSync(directory, { recursive: true, force: true })
}
