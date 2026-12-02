import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ExportService } from '../src/archive/export.ts'
import { ExportV2Service } from '../src/archive/export-v2.ts'
import { Bridge } from '../src/core/bridge.ts'
import { startHttp } from '../src/mcp/http.ts'
const run=promisify(execFile),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
test('projection tool has CLI, stdio and HTTP parity with current owner authorization',async()=>{
 const root=mkdtempSync(join(tmpdir(),'bridge-projection-mcp-')),archive=join(root,'archive'),history=join(root,'history'),config=join(root,'bridge.json')
 mkdirSync(archive,{mode:0o700});chmodSync(archive,0o700);mkdirSync(history)
 writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['demo'],reader:['demo'],outsider:[]},archive:{root:'archive',sources:{pi:{project:'demo',kind:'pi',root:'history'}}}}))
 writeFileSync(join(history,'session.jsonl'),[{type:'session',version:3,id:'session'},{type:'message',id:'message',message:{role:'user',content:'portable needle'}}].map(x=>JSON.stringify(x)).join('\n')+'\n')
 const call=async(principal:string,name:string,args:object)=>JSON.parse((await run(process.execPath,[cli,'call',config,principal,name,JSON.stringify(args)],{timeout:30000})).stdout)
 const grants={owner:['demo'],reader:['demo'],outsider:[]}
 const bridge=new Bridge(':memory:',grants),legacy=new ExportService(archive,grants,{pi:{project:'demo',kind:'pi',root:history}}),v2=new ExportV2Service(archive,legacy,grants)
 const server=await startHttp(bridge,new Map([['owner-secret','owner'],['reader-secret','reader']]),0,new Map(),undefined,legacy,v2)
 const stdio=new Client({name:'projection-stdio',version:'1'}),http=new Client({name:'projection-http',version:'1'}),reader=new Client({name:'projection-reader',version:'1'})
 try{
  const published=await call('owner','export_v2_run',{project:'demo',source:'pi'})
  assert.equal(published.status.state,'published')
  const args={project:'demo',source:'pi',job:published.status.job}
  const first=await call('owner','archive_v2_project',args)
  assert.equal(first.reused,false);assert.equal(first.manifest.counts.messages,1)
  assert.match(readFileSync(join(first.path,'messages.jsonl'),'utf8'),/portable needle/)
  await stdio.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'owner'],stderr:'pipe'}))
  const second=await stdio.callTool({name:'archive_v2_project',arguments:args})
  assert.equal((second.structuredContent as {reused:boolean}).reused,true)
  await http.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`),{requestInit:{headers:{Authorization:'Bearer owner-secret'}}}))
  const third=await http.callTool({name:'archive_v2_project',arguments:args})
  assert.equal((third.structuredContent as {path:string}).path,first.path)
  await reader.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`),{requestInit:{headers:{Authorization:'Bearer reader-secret'}}}))
  const denied=await reader.callTool({name:'archive_v2_project',arguments:args})
  assert.equal(denied.isError,true)
 }finally{await Promise.allSettled([stdio.close(),http.close(),reader.close()]);await server.close();bridge.close();rmSync(root,{recursive:true,force:true})}
})
