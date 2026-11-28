import { createInterface } from 'node:readline'

const sessionId = 'bridge-fixture'
let promptRequest
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line)
  switch (message.method) {
    case 'initialize':
      send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } })
      break
    case 'session/new':
      send({ id: message.id, result: { sessionId } })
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
