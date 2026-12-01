import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const run=promisify(execFile),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
test('v2 CLI and stdio MCP resume a Pi export and read the same offline publication while v1 stays intact',async()=>{
 const root=mkdtempSync(join(tmpdir(),'bridge-v2-cli-'))
 const archive=join(root,'archive'),history=join(root,'history'),config=join(root,'bridge.json')
 mkdirSync(archive,{mode:0o700});chmodSync(archive,0o700);mkdirSync(history)
 writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['demo'],reader:['demo'],outsider:[]},archive:{root:'archive',sources:{pi:{project:'demo',kind:'pi',root:'history'}}}}))
 for(const [id,text] of [['a','one needle'],['b','two needle']])writeFileSync(join(history,`${id}.jsonl`),[
  {type:'session',version:3,id},
  {type:'message',id:`${id}-m`,message:{role:'user',content:text}},
 ].map(x=>JSON.stringify(x)).join('\n')+'\n')
 const call=async(principal:string,name:string,args:object)=>JSON.parse((await run(process.execPath,[cli,'call',config,principal,name,JSON.stringify(args)],{timeout:20000})).stdout)
 const client=new Client({name:'v2-test',version:'1'})
 try{
  const available=await call('owner','export_v2_sources',{project:'demo'})
  assert.equal(available.sources[0].kind,'pi');assert.equal(available.sources[0].attachments,false)
  const legacy=await call('owner','export_run',{project:'demo',source:'pi',limit:1})
  assert.equal(legacy.exported.length,1)
  const legacyList=await call('owner','archive_list',{project:'demo',source:'pi'})
  const legacyBytes=(()=>{const walk=(dir:string):Buffer|undefined=>{for(const item of readdirSync(dir,{withFileTypes:true})){const path=join(dir,item.name);if(item.isDirectory()){const found=walk(path);if(found)return found}else if(item.name==='archive.json')return readFileSync(path)}return undefined};return walk(archive)})()
  assert.ok(legacyBytes)
  const first=await call('owner','export_v2_run',{project:'demo',source:'pi',limit:1})
  assert.equal(first.status.state,'paused');assert.ok(first.status.resume)
  await assert.rejects(call('outsider','export_v2_run',{project:'demo',source:'pi'}),/forbidden/)
  const second=await call('owner','export_v2_run',{project:'demo',source:'pi',limit:1,job:first.status.job,token:first.status.resume})
  assert.equal(second.status.state,'published');assert.equal(second.status.counts.messages,2)
  assert.deepEqual(await call('owner','archive_list',{project:'demo',source:'pi'}),legacyList)
  const afterBytes=(()=>{const walk=(dir:string):Buffer|undefined=>{for(const item of readdirSync(dir,{withFileTypes:true})){const path=join(dir,item.name);if(item.isDirectory()){const found=walk(path);if(found)return found}else if(item.name==='archive.json')return readFileSync(path)}return undefined};return walk(archive)})()
  assert.deepEqual(afterBytes,legacyBytes)
  rmSync(history,{recursive:true})
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'reader'],stderr:'pipe'}))
  const listed=await client.callTool({name:'archive_v2_list',arguments:{project:'demo',source:'pi',limit:1}})
  const page=listed.structuredContent as {items:{id:string}[];nextCursor:string}
  assert.equal(page.items.length,1);assert.ok(page.nextCursor)
  const next=await call('reader','archive_v2_list',{project:'demo',source:'pi',limit:1,cursor:page.nextCursor})
  assert.equal(next.items.length,1)
  const records=await call('owner','archive_v2_records',{project:'demo',source:'pi',conversation:page.items[0]!.id})
  const fragment=await call('owner','archive_v2_text',{project:'demo',source:'pi',conversation:page.items[0]!.id,message:records.items[0].id})
  assert.match(fragment.content,/needle/)
  const raw=await call('owner','archive_v2_raw',{project:'demo',source:'pi',conversation:page.items[0]!.id,message:records.items[0].id})
  assert.equal(raw.encoding,'base64')
  const search=await call('owner','archive_v2_search',{project:'demo',source:'pi',text:'needle'})
  assert.equal(search.items.length,2)
  await assert.rejects(call('reader','archive_v2_status',{project:'demo',source:'pi',job:first.status.job}),/job_not_found/)
 }finally{await client.close();rmSync(root,{recursive:true,force:true})}
})
