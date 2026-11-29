import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import { client, methods, ndJsonStream, PROTOCOL_VERSION, type NewSessionRequest, type McpServerStdio } from '@agentclientprotocol/sdk'

export async function runAcpTurn(
  child: ChildProcessWithoutNullStreams, cwd: string, prompt: string, maxOutput: number, authMethod?: string,
  mcpServers: readonly McpServerStdio[] = [],
): Promise<string> {
  const output: string[] = []
  let sessionId: string | undefined
  let bytes = 0
  let outputLimitExceeded = false
  const protocol = client({ name: 'bridge-anything' })
    .onRequest(methods.client.session.requestPermission, () => ({ outcome: { outcome: 'cancelled' } }))
    .onNotification(methods.client.session.update, ({ params: { sessionId: source, update } }) => {
      if (source !== sessionId || update.sessionUpdate !== 'agent_message_chunk' ||
          update.content.type !== 'text' || outputLimitExceeded) return
      bytes += Buffer.byteLength(update.content.text)
      if (bytes > maxOutput) {
        outputLimitExceeded = true
        child.kill('SIGKILL')
        return
      }
      output.push(update.content.text)
    })
  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>, {
    maxMessageBytes: 2 * 1024 * 1024,
  })
  try {
    return await protocol.connectWith(stream, async ctx => {
      const initialized = await ctx.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'bridge-anything', version: '1' },
      })
      if (initialized.protocolVersion !== PROTOCOL_VERSION) throw new Error('unsupported ACP protocol version')
      if (authMethod !== undefined) {
        if (!initialized.authMethods?.some(method => method.id === authMethod)) {
          throw new Error('configured ACP authentication method is not advertised')
        }
        await ctx.request(methods.agent.authenticate, { methodId: authMethod, _meta: { headless: true } })
      }
      const sessionRequest: NewSessionRequest = { cwd, mcpServers: [...mcpServers] }
      const session = await ctx.request(methods.agent.session.new, sessionRequest)
      sessionId = session.sessionId
      const result = await ctx.request(methods.agent.session.prompt, {
        sessionId, prompt: [{ type: 'text', text: prompt }],
      })
      if (result.stopReason !== 'end_turn') throw new Error(`ACP stopped without completing the turn: ${result.stopReason}`)
      return output.join('')
    })
  } catch (error) {
    if (outputLimitExceeded) throw new Error('agent output limit exceeded')
    throw error
  }
}
