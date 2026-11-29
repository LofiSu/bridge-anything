import { createInterface } from 'node:readline'

const sessionId = 'bridge-fixture'
let promptRequest
const requiresAuth = process.argv.includes('--requires-auth')
let authenticated = false
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line)
  switch (message.method) {
    case 'initialize':
      send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {},
        authMethods: requiresAuth ? [{ id: 'fixture_auth', name: 'Fixture authentication' }] : [],
      } })
      break
    case 'authenticate':
      authenticated = message.params.methodId === 'fixture_auth' && message.params._meta?.headless === true
      send(authenticated ? { id: message.id, result: {} } :
        { id: message.id, error: { code: -32602, message: 'invalid fixture authentication' } })
      break
    case 'session/new':
      if (process.argv.includes('--requires-mcp')) {
        const [server] = message.params.mcpServers
        if (message.params.mcpServers.length !== 1 || server.name !== 'bridge' ||
            server.command !== process.execPath || server.args.join(' ') !== 'bridge mcp' ||
            server.env[0]?.name !== 'FIXTURE' || server.env[0]?.value !== 'enabled') {
          send({ id: message.id, error: { code: -32602, message: 'missing or incorrect MCP registration' } })
          break
        }
      }
      send(requiresAuth && !authenticated
        ? { id: message.id, error: { code: -32603, message: 'fixture authentication required' } }
        : { id: message.id, result: { sessionId } })
      break
    case 'session/prompt':
      promptRequest = message
      send({
        id: 'permission', method: 'session/request_permission',
        params: { sessionId, options: [{ optionId: 'write', name: 'Allow write', kind: 'allow_once' }], toolCall: { toolCallId: 'write' } },
      })
      break
    default:
      if (message.id === 'permission' && message.result?.outcome?.outcome === 'cancelled') {
        send({ method: 'session/update', params: {
          sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: promptRequest.params.prompt[0].text } },
        } })
        send({ id: promptRequest.id, result: { stopReason: 'end_turn' } })
      }
  }
}
