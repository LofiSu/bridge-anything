import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ExportService } from '../src/archive/export.ts'
import { ExportV2Service } from '../src/archive/export-v2.ts'
import { Bridge } from '../src/core/bridge.ts'
import { startHttp } from '../src/mcp/http.ts'

test('authenticated HTTP MCP exposes the same published v2 archive with principal grants',async()=>{
 const root=mkdtempSync(join(tmpdir(),'bridge-v2-http-')),archive=join(root,'archive'),history=join(root,'history')
 mkdirSync(archive,{mode:0o700});chmodSync(archive,0o700);mkdirSync(history)
 writeFileSync(join(history,'session.jsonl'),[
  {type:'session',version:3,id:'s'},
  {type:'message',id:'m',message:{role:'user',content:'HTTP needle'}},
 ].map(x=>JSON.stringify(x)).join('\n')+'\n')
 const grants={owner:['demo'],outsider:['other']}
 const bridge=new Bridge(':memory:',grants)
 const legacy=new ExportService(archive,grants,{pi:{project:'demo',kind:'pi',root:history}})
 const v2=new ExportV2Service(archive,legacy,grants)
 const server=await startHttp(bridge,new Map([['owner-secret','owner'],['outsider-secret','outsider']]),0,new Map(),undefined,legacy,v2)
 const clients=['owner','outsider'].map(name=>new Client({name,version:'1'}))
 try{
  for(const [index,name] of ['owner','outsider'].entries())await clients[index]!.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`),{requestInit:{headers:{Authorization:`Bearer ${name}-secret`}}}))
  const denied=await clients[1]!.callTool({name:'archive_v2_list',arguments:{project:'demo',source:'pi'}})
  assert.equal(denied.isError,true)
  const exported=await clients[0]!.callTool({name:'export_v2_run',arguments:{project:'demo',source:'pi'}})
  assert.equal(exported.isError,undefined)
  assert.equal((exported.structuredContent as {status:{state:string}}).status.state,'published')
  rmSync(history,{recursive:true})
  const listed=await clients[0]!.callTool({name:'archive_v2_list',arguments:{project:'demo',source:'pi'}})
  assert.equal((listed.structuredContent as {items:unknown[]}).items.length,1)
  const searched=await clients[0]!.callTool({name:'archive_v2_search',arguments:{project:'demo',source:'pi',text:'needle'}})
  assert.equal((searched.structuredContent as {items:unknown[]}).items.length,1)
 }finally{await Promise.allSettled(clients.map(x=>x.close()));await server.close();bridge.close();rmSync(root,{recursive:true,force:true})}
})
