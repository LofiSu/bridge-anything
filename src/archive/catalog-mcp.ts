import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { ExportV2Service } from './export-v2.ts'

export function registerCatalogTools(server: McpServer, service: ExportV2Service, principal: string): void {
  const id = z.string().min(1).max(256)
  const recordId = z.string().min(1).max(4096)
  const cursor = z.string().max(65536).optional()
  const scope = { project:id, source:id }
  const page = { cursor, limit:z.number().int().min(1).max(100).optional(), maxBytes:z.number().int().min(1).max(262144).optional() }
  const readonly = {readOnlyHint:true,openWorldHint:false}
  // MCP returns both a text rendering and structuredContent. A catalog page's
  // own 262 KiB budget cannot bound the duplicated wire response. At 80 KiB,
  // even a second JSON escaping pass plus the structured copy fits 262 KiB.
  const mcpPageBytes=81920
  const result = (value: Record<string,unknown>) => {
    const wrapped={content:[{type:'text' as const,text:JSON.stringify(value)}],structuredContent:value}
    if(Buffer.byteLength(JSON.stringify(wrapped))>262144)throw new Error('v2 tool response budget exceeded')
    return wrapped
  }
  const bounded=<Q extends {maxBytes?:number}>(query:Q):Q=>({...query,maxBytes:Math.min(query.maxBytes??mcpPageBytes,mcpPageBytes)})
  server.registerTool('export_v2_sources', {description:'List configured sources currently supported by the version 2 catalog producer and their verified limits.',annotations:readonly,
    inputSchema:{project:id,limit:z.number().int().min(1).max(100).optional(),cursor:z.string().max(2048).optional()}},
    ({project,limit,cursor})=>result(service.sources(principal,project,limit,cursor)))
  server.registerTool('export_v2_run', {
    description:'Export a bounded page of a configured Pi, Gemini or Cline local history source into a version 2 archive. Return the owner resume token and partial/failure status. Existing archives remain unchanged.',
    inputSchema:{...scope,limit:z.number().int().min(1).max(10).optional(),job:recordId.optional(),token:z.string().max(128).optional()},
  }, async ({project,source,limit,job,token},extra)=>result(await service.run(principal,project,source,limit,job,token,extra.signal)))
  server.registerTool('export_v2_convert', {
    description:'Explicitly convert a configured, existing version 1 archive to version 2 without modifying the original. Parsed legacy raw has no original-byte provenance; conversion remains partial.',
    inputSchema:{...scope,limit:z.number().int().min(1).max(10).optional(),job:recordId.optional(),token:z.string().max(128).optional()},
  },async ({project,source,limit,job,token},extra)=>result(await service.convert(principal,project,source,limit,job,token,extra.signal)))
  server.registerTool('archive_v2_project', {
    description:'Write a bounded portable manifest, JSONL, Markdown, raw records and verified attachments for your current published version 2 job. The catalog remains authoritative.',
    inputSchema:{...scope,job:recordId},
  },async ({project,source,job},extra)=>{const value=await service.project(principal,project,source,job,extra.signal);return result({path:value.path,manifest:value.manifest,reused:value.reused})})
  server.registerTool('archive_v2_list', {description:'List published version 2 conversations offline.',annotations:readonly,inputSchema:{...scope,...page}},
    async ({project,source,...query})=>result(await service.query(principal,project,source,{type:'list',...bounded(query)})))
  server.registerTool('archive_v2_records', {description:'List bounded published message metadata, including content and raw references.',annotations:readonly,inputSchema:{...scope,conversation:recordId,...page}},
    async ({project,source,...query})=>result(await service.query(principal,project,source,{type:'records',...bounded(query)})))
  server.registerTool('archive_v2_text', {description:'Read a published message text fragment by conversation and message membership.',annotations:readonly,
    inputSchema:{...scope,conversation:recordId,message:recordId,cursor,maxCodeUnits:z.number().int().min(1).max(32768).optional(),maxBytes:z.number().int().min(1).max(262144).optional()}},
    async ({project,source,...query})=>result(await service.query(principal,project,source,{type:'text',...bounded(query)})))
  server.registerTool('archive_v2_raw', {description:'Read a published conversation or message raw JSON fragment as base64. Raw content is normalized and credential-filtered by the producer.',annotations:readonly,
    inputSchema:{...scope,conversation:recordId,message:recordId.optional(),cursor,maxDataBytes:z.number().int().min(1).max(65536).optional(),maxBytes:z.number().int().min(1).max(262144).optional()}},
    async ({project,source,...query})=>result(await service.query(principal,project,source,{type:'raw',...bounded(query)})))
  server.registerTool('archive_v2_attachment', {description:'Read a verified base64 page of an attachment belonging to a published message.',annotations:readonly,
    inputSchema:{...scope,conversation:recordId,message:recordId,index:z.number().int().min(0).max(127),cursor:z.string().max(4096).optional(),maxDataBytes:z.number().int().min(1).max(32768).optional()}},
    async ({project,source,conversation,message,index,cursor,maxDataBytes},extra)=>result(await service.attachment(principal,project,source,conversation,message,index,cursor,maxDataBytes,extra.signal)))
  server.registerTool('archive_v2_search', {description:'Exact UTF-16 search over published and retained version 2 messages; zero-hit pages may advance.',annotations:readonly,
    inputSchema:{...scope,text:z.string().min(1).max(4096),...page,scanBudgetBytes:z.number().int().min(2).max(1048576).optional()}},
    async ({project,source,...query})=>result(await service.query(principal,project,source,{type:'search',...bounded(query)})))
  server.registerTool('archive_v2_status', {description:'Read your version 2 export job status.',annotations:readonly,inputSchema:{...scope,job:recordId}},
    async ({project,source,job})=>result(await service.query(principal,project,source,{type:'status',job})))
  server.registerTool('archive_v2_facts', {description:'Read paged export failures or missing capabilities.',annotations:readonly,
    inputSchema:{...scope,job:recordId,kind:z.enum(['failure','missing']),...page}},
    async ({project,source,...query})=>result(await service.query(principal,project,source,{type:'facts',...bounded(query)})))
  server.registerTool('archive_v2_cancel', {description:'Cancel your version 2 export job.',inputSchema:{...scope,job:recordId}},
    async ({project,source,job})=>result(await service.control(principal,project,source,'cancel',job)))
  server.registerTool('archive_v2_resume_token', {description:'Reissue a resume token for your version 2 export job.',inputSchema:{...scope,job:recordId}},
    async ({project,source,job})=>result(await service.control(principal,project,source,'resume-token',job)))
}
