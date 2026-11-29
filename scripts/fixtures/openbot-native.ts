import assert from 'node:assert/strict'
import { createOpenBotLogger } from '@openbot/logging'
import { Effect } from 'effect'
import { McpGateway } from '../src/backend/agent/mcp-gateway'
import { findAgentMcpTool, mcpServersFromGateway, mcpToolCallResponse } from '../src/backend/agent/mcp-tools'
import { runCauseEffect } from '../src/backend/effect-boundary'
import { McpServerStore } from '../src/backend/mcp-server-store'
import { OpenBotDatabase } from '../src/backend/openbot-database'
import { NO_PROVIDER_CREDENTIALS } from '../src/backend/provider-drivers'

const [root, url] = process.argv.slice(2)
const token = process.env.BRIDGE_FIXTURE_TOKEN
assert.ok(root && url && token)
const database = new OpenBotDatabase(root)
try {
  await runCauseEffect(database.initialize())
  const store = new McpServerStore(database)
  const gateway = new McpGateway({
    servers: store,
    credentials: NO_PROVIDER_CREDENTIALS,
    computerUseMcpServer: () => null,
    logger: createOpenBotLogger('agent-service', () => undefined),
    hooks: { emitError: () => undefined, refreshAllAgentRuntimes: () => Effect.void },
  })
  const connector = store.save({
    id: '', name: 'bridge', transport: 'http', enabled: true,
    command: '', args: [], env: [], envPassthrough: [], workingDirectory: root, url,
    headers: [{ key: 'Authorization', value: 'Bearer ' + token }],
  })
  const tools = mcpServersFromGateway(gateway, undefined, () => [connector])
  const found = findAgentMcpTool(tools.forAgent('fixture-agent'), 'bridge.send_message')
  assert.ok(found)
  const sent = await runCauseEffect(tools.callTool(found.config, found.tool, {
    project: 'smoke', recipient: 'peer', body: 'OpenBot native delivery', key: 'openbot-native',
  }))
  assert.ok('result' in sent, JSON.stringify(sent))
  const result = mcpToolCallResponse(sent.result)
  assert.ok(result.success, JSON.stringify(result))
  const receipt = result.contentItems[0]
  assert.ok(receipt?.type === 'inputText')
  process.stdout.write(JSON.parse(receipt.text).id + '\n')
} finally {
  database.close()
}
