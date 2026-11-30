import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { ExportService } from './export.ts'

export function registerArchiveTools(server: McpServer, service: ExportService, principal: string): void {
  const identifier = z.string().min(1).max(256)
  const cursor = z.string().max(2048).optional()
  const source = { project: identifier, source: identifier }
  const page = { limit: z.number().int().min(1).max(100).optional(), cursor }
  const readOnly = { readOnlyHint: true, openWorldHint: false }
  const result = (value: Record<string, unknown>) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value })

  server.registerTool('export_sources', {
    description: 'List configured history export sources in an authorized project. Paths and credentials are not exposed.',
    annotations: readOnly, inputSchema: { project: identifier },
  }, ({ project }) => result({ sources: service.sources(principal, project) }))
  server.registerTool('export_run', {
    description: 'Export a bounded page from a configured local or Grok source. Inspect errors on every page. Restart without cursor to retry failed records; set textOnly to skip Bot attachment downloads. No new chats are sent.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { ...source, limit: z.number().int().min(1).max(10).optional(), cursor, textOnly: z.boolean().optional() },
  }, async ({ project, source, limit, cursor, textOnly }, extra) => result(await service.exportPage(principal, project, source, limit, cursor, textOnly, extra.signal)))
  server.registerTool('archive_list', {
    description: 'List exported conversations offline. Cursor expires when this source archive changes. Source and retained history counts appear only when membership is known.',
    annotations: readOnly, inputSchema: { ...source, ...page },
  }, ({ project, source, limit, cursor }) => result(service.list(principal, project, source, limit, cursor)))
  server.registerTool('archive_read', {
    description: 'Read a bounded offline conversation text page. Raw records and attachments remain in the local archive. When known, source/retained counts and inLatestSource flags distinguish latest source membership from retained archive history; retained order is not native chronology.',
    annotations: readOnly, inputSchema: { ...source, id: identifier, ...page },
  }, ({ project, source, id, limit, cursor }) => result(service.read(principal, project, source, id, limit, cursor)))
  server.registerTool('archive_search', {
    description: 'Search exported message text offline by case-sensitive substring. Raw records are omitted from tool responses. Optional inLatestSource flags distinguish source membership from retained history.',
    annotations: readOnly, inputSchema: { ...source, query: z.string().min(1).max(4096), ...page },
  }, ({ project, source, query, limit, cursor }) => result(service.search(principal, project, source, query, limit, cursor)))
}
