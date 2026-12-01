import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ExportService } from '../src/archive/export.ts'
import { ExportV2Service } from '../src/archive/export-v2.ts'
import { Bridge } from '../src/core/bridge.ts'
import { createMcpServer } from '../src/mcp/server.ts'

test('v2 MCP pages stay within actual serialized response envelope',async()=>{
 const root=mkdtempSync(join(tmpdir(),'bridge-v2-envelope-')),archive=join(root,'archive'),history=join(root,'history')
 mkdirSync(archive,{mode:0o700});chmodSync(archive,0o700);mkdirSync(history)
 const grants={owner:['p']},legacy=new ExportService(archive,grants,{pi:{project:'p',kind:'pi',root:history}})
 const v2=new ExportV2Service(archive,legacy,grants)
 const scope={principal:'owner',project:'p',source:legacy.configuredSource('owner','p','pi').key}
 const bridge=new Bridge(':memory:',grants),server=createMcpServer(bridge,'owner',legacy,v2),client=new Client({name:'envelope-test',version:'1'})
 try{
  const begun=await v2.catalog.command(scope,{type:'begin',sourceFingerprint:'fixture',adapterVersion:'fixture',startPosition:'0',manifest:{history:true,raw:false,attachments:false}})
  const staged=await v2.catalog.stage(scope,begun.job,(async function*(){
   for(let i=0;i<80;i++){
    const id=`c${String(i).padStart(3,'0')}`
    yield {type:'conversation' as const,id,title:'"'.repeat(3000)}
    yield {type:'conversation-end' as const,id,semantics:'snapshot-retain' as const}
   }
   yield {type:'checkpoint' as const,position:'80',sourceFingerprint:'fixture',inventoryComplete:true}
  })())
  assert.equal(staged.state,'paused')
  await v2.catalog.command(scope,{type:'publish',job:staged.job,sourceFingerprint:'fixture',completeness:'complete',inventoryComplete:true})
  const [local,remote]=InMemoryTransport.createLinkedPair();await server.connect(remote);await client.connect(local)
  const first=await client.callTool({name:'archive_v2_list',arguments:{project:'p',source:'pi',limit:100,maxBytes:262144}})
  assert.equal(first.isError,undefined,JSON.stringify(first).slice(0,500))
  assert.ok(Buffer.byteLength(JSON.stringify(first))<=262144)
  const page=first.structuredContent as {items:unknown[];nextCursor:string|null}
  assert.ok(page.items.length>0);assert.ok(page.nextCursor)
 }finally{await Promise.allSettled([client.close(),server.close()]);bridge.close();rmSync(root,{recursive:true,force:true})}
})

test('v2 source discovery pages configured Pi registrations and binds cursors',async()=>{
 const root=mkdtempSync(join(tmpdir(),'bridge-v2-sources-')),archive=join(root,'archive'),history=join(root,'history')
 mkdirSync(archive,{mode:0o700});chmodSync(archive,0o700);mkdirSync(history)
 const grants={owner:['p']}
 const sources=Object.fromEntries(Array.from({length:120},(_,i)=>[`pi${String(i).padStart(3,'0')}`,{project:'p',kind:'pi' as const,root:history}]))
 const legacy=new ExportService(archive,grants,sources),v2=new ExportV2Service(archive,legacy,grants)
 const bridge=new Bridge(':memory:',grants),server=createMcpServer(bridge,'owner',legacy,v2),client=new Client({name:'sources-test',version:'1'})
 try{
  const [local,remote]=InMemoryTransport.createLinkedPair();await server.connect(remote);await client.connect(local)
  const first=await client.callTool({name:'export_v2_sources',arguments:{project:'p',limit:100}})
  assert.equal(first.isError,undefined)
  assert.ok(Buffer.byteLength(JSON.stringify(first))<=262144)
  const page=first.structuredContent as {sources:{id:string}[];nextCursor:string}
  assert.equal(page.sources.length,100);assert.ok(page.nextCursor)
  const second=await client.callTool({name:'export_v2_sources',arguments:{project:'p',limit:100,cursor:page.nextCursor}})
  const next=second.structuredContent as {sources:{id:string}[];nextCursor:null}
  assert.equal(next.sources.length,20);assert.equal(next.nextCursor,null)
  const changed=await client.callTool({name:'export_v2_sources',arguments:{project:'p',limit:100,cursor:page.nextCursor+'x'}})
  assert.equal(changed.isError,true)
 }finally{await Promise.allSettled([client.close(),server.close()]);bridge.close();rmSync(root,{recursive:true,force:true})}
})
