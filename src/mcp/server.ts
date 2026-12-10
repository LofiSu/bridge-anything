import { readFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { registerArchiveTools } from '../archive/mcp.ts'
import { registerCatalogTools } from '../archive/catalog-mcp.ts'
import type { ExportService } from '../archive/export.ts'
import type { ExportV2Service } from '../archive/export-v2.ts'
import type { Bridge } from '../core/bridge.ts'
import type { SoftwareService } from '../software/service.ts'

function result(value: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    structuredContent: value,
  }
}
function softwareResult(value: Record<string, unknown>) {
  const response = result(value)
  if (Buffer.byteLength(JSON.stringify(response)) > 262144) throw new Error('software response budget exceeded')
  return response
}

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }

const identifier = z.string().trim().min(1).max(256)
const softwareProject = z.string().min(1).max(256)
const text = z.string().min(1).max(65_536)

export function createMcpServer(bridge: Bridge, principal: string, archive?: ExportService, archiveV2?: ExportV2Service, software?: SoftwareService): McpServer {
  const server = new McpServer({ name: 'bridge-anything', version })

  server.registerTool('targets_list', {
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'List target identities and execution capabilities visible in a project.',
    inputSchema: { project: identifier },
  }, ({ project }) => result({ targets: bridge.targets(principal, project) }))

  server.registerTool('harness_current', {
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'Read the current default destination for this identity in a project.',
    inputSchema: { project: identifier },
  }, ({ project }) => result({ route: bridge.currentTarget(principal, project) }))

  server.registerTool('harness_switch', {
    description: 'Select this identity’s default destination for messages and delegated tasks. Use null to restore the configured route; supply the version returned by harness_current.',
    inputSchema: { project: identifier, target: identifier.nullable(), expectedVersion: z.number().int().nonnegative() },
  }, ({ project, target, expectedVersion }) => result({ route: bridge.selectTarget(principal, project, target, expectedVersion) }))

  server.registerTool('send_message', {
    description: 'Place a message in an agent mailbox. Reuse the key to retry the same request.',
    inputSchema: { project: identifier, recipient: identifier.optional(), body: text, key: identifier },
  }, ({ project, recipient, body, key }) => result({ ...bridge.send(principal, project, recipient, body, key) }))

  server.registerTool('inbox_list', {
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'Read unacknowledged messages for the connected identity.',
    inputSchema: { project: identifier, limit: z.number().int().min(1).max(100).optional(), cursor: identifier.optional() },
  }, ({ project, limit, cursor }) => result(bridge.inboxPage(principal, project, limit ?? 20, cursor)))

  server.registerTool('reply', {
    description: 'Reply to a received message in the original conversation.',
    inputSchema: { id: identifier, body: text, key: identifier },
  }, ({ id, body, key }) => result({ ...bridge.reply(principal, id, body, key) }))

  server.registerTool('acknowledge', {
    description: 'Acknowledge a received message so it leaves the unread inbox.',
    inputSchema: { id: identifier },
  }, ({ id }) => {
    bridge.acknowledge(principal, id)
    return result({ acknowledged: true })
  })

  server.registerTool('memory_get', {
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'Read a shared project memory entry by key.',
    inputSchema: { project: identifier, key: identifier },
  }, ({ project, key }) => result({ entry: bridge.getMemory(principal, project, key) ?? null }))

  server.registerTool('memory_list', {
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'List project memory entries in key order using a cursor.',
    inputSchema: { project: identifier, limit: z.number().int().min(1).max(100).optional(), cursor: identifier.optional() },
  }, ({ project, limit, cursor }) => result(bridge.memoryPage(principal, project, limit ?? 20, cursor)))

  server.registerTool('memory_put', {
    description: 'Save shared project memory using version 0 to create or the current version to update.',
    inputSchema: { project: identifier, key: identifier, value: text, expectedVersion: z.number().int().nonnegative() },
  }, ({ project, key, value, expectedVersion }) => result({
    entry: bridge.putMemory(principal, project, key, value, expectedVersion),
  }))

  server.registerTool('delegate_task', {
    description: 'Queue a task for an execution-enabled target.',
    inputSchema: { project: identifier, target: identifier.optional(), prompt: text, key: identifier },
  }, ({ project, target, prompt, key }) => result({ task: bridge.delegate(principal, project, target, prompt, key) }))

  server.registerTool('task_get', {
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'Read the status and result of a task you submitted.',
    inputSchema: { id: identifier },
  }, ({ id }) => result({ task: bridge.taskStatus(principal, id) }))

  server.registerTool('task_cancel', {
    description: 'Cancel a queued task or request cancellation of a running task you submitted.',
    inputSchema: { id: identifier },
  }, ({ id }) => result({ task: bridge.cancelTask(principal, id) }))

  if (archive) registerArchiveTools(server, archive, principal)
  if (archiveV2) registerCatalogTools(server, archiveV2, principal)
  if (software) {
    server.registerTool('software_list', {
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: 'List configured software operations available to a project.',
      inputSchema: { project: softwareProject, limit: z.number().int().min(1).max(100).optional(), cursor: identifier.optional() },
    }, ({ project, limit, cursor }) => softwareResult(software.list(principal, project, limit, cursor)))
    server.registerTool('software_info', {
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: 'Describe the typed operations of a configured software binding.',
      inputSchema: { project: softwareProject, binding: identifier, limit: z.number().int().min(1).max(100).optional(), cursor: identifier.optional() },
    }, ({ project, binding, limit, cursor }) => softwareResult(software.info(principal, project, binding, limit, cursor)))
    server.registerTool('software_run', {
      description: 'Execute a typed operation through a configured real software backend.',
      inputSchema: { project: softwareProject, binding: identifier, operation: identifier, revision: identifier, input: z.record(z.string(), z.unknown()) },
    }, async ({ project, binding, operation, revision, input }, extra) => softwareResult(await software.run(principal, project, binding, operation, revision, input, extra.signal)))
    server.registerTool('software_generate', {
      description: 'Generate a Bridge-owned CLI for a configured software binding.',
      inputSchema: { project: softwareProject, binding: identifier },
    }, ({ project, binding }) => softwareResult(software.generate(principal, project, binding)))
  }
  return server
}
