import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {chmodSync,mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

const sha=(value:Uint8Array)=>createHash('sha256').update(value).digest('hex')
const run=promisify(execFile),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-kimi-code-'))),archive=join(root,'archive'),home=join(root,'kimi-home')
 mkdirSync(archive,{mode:0o700});chmodSync(archive,0o700);mkdirSync(home,{mode:0o700})
 const grants={owner:['project'],outsider:[]},legacy=new ExportService(archive,grants,{kimi:{project:'project',kind:'kimi-code',root:home}})
 const v2=new ExportV2Service(archive,legacy,grants)
 const session=join(home,'sessions','wd-project','session_1'),agents=join(session,'agents')
 mkdirSync(agents,{recursive:true,mode:0o700})
 writeFileSync(join(session,'state.json'),JSON.stringify({title:'Kimi session',createdAt:12345}))
 writeFileSync(join(home,'session_index.jsonl'),JSON.stringify({sessionId:'session_1',sessionDir:session,workDir:'/example/workspace'})+'\n')
 const agent=(id:string,rows:unknown[],blobs:Record<string,Buffer>={})=>{
  const dir=join(agents,id);mkdirSync(dir,{mode:0o700})
  writeFileSync(join(dir,'wire.jsonl'),[{type:'metadata',protocol_version:'1.5',min_protocol_version:'1.5',created_at:12345},...rows].map(row=>JSON.stringify(row)).join('\n')+'\n')
  if(Object.keys(blobs).length){const path=join(dir,'blobs');mkdirSync(path,{mode:0o700});for(const [name,data] of Object.entries(blobs))writeFileSync(join(path,name),data)}
 }
 return {root,home,v2,agent,close:()=>rmSync(root,{recursive:true,force:true})}
}

test('Kimi Code main and subagent wire history, raw records and owned blob bytes export through v2',async()=>{
 const f=fixture()
 try{
  const image=Buffer.from('kimi image bytes'),hash=sha(image)
  f.agent('main',[
   {type:'context.append_message',time:1700000000000,message:{role:'user',content:[{type:'text',text:'hello Kimi'},{type:'image_url',imageUrl:{url:`blobref:image/png;${hash}`}}],toolCalls:[]}},
   {type:'context.append_loop_event',time:1700000000100,event:{type:'content.part',part:{type:'text',text:'answer'}}},
   {type:'context.append_loop_event',event:{type:'tool.call',name:'Read',toolCallId:'t1'}},
  ],{[hash]:image})
  f.agent('agent-0',[{type:'context.append_message',message:{role:'user',content:[{type:'text',text:'subagent request'}],toolCalls:[]}}])
  const first=await f.v2.run('owner','project','kimi',1)
  assert.equal(first.status.state,'paused')
  const final=await f.v2.run('owner','project','kimi',1,first.status.job,first.status.resume!)
  assert.equal(final.status.state,'published');assert.equal(final.status.completeness,'complete')
  const list=await f.v2.query('owner','project','kimi',{type:'list'})
  assert.equal(list.items.length,2)
  const records=await Promise.all(list.items.map(item=>f.v2.query('owner','project','kimi',{type:'records',conversation:item.id})))
  assert.deepEqual(records.map(page=>page.items.length).sort((a,b)=>a-b),[2,4])
  const main=records.find(page=>page.items.some(item=>item.attachments.length))!
  const item=main.items.find(entry=>entry.attachments.length)!
  const downloaded=await f.v2.attachmentBytes('owner','project','kimi',list.items[records.indexOf(main)]!.id,item.id,0)
  assert.deepEqual(downloaded,image)
  const text=await f.v2.query('owner','project','kimi',{type:'text',conversation:list.items[records.indexOf(main)]!.id,message:item.id})
  assert.equal(text.content,'hello Kimi')
  const raw=await f.v2.query('owner','project','kimi',{type:'raw',conversation:list.items[records.indexOf(main)]!.id,message:item.id})
  assert.match(Buffer.from(raw.data,'base64').toString(),/context.append_message/)
  const metadata=await f.v2.query('owner','project','kimi',{type:'raw',conversation:list.items[records.indexOf(main)]!.id})
  assert.match(Buffer.from(metadata.data,'base64').toString(),/sessionIndex/)
  await assert.rejects(f.v2.attachmentBytes('outsider','project','kimi',list.items[records.indexOf(main)]!.id,item.id,0),/forbidden/)
 }finally{f.close()}
})

test('Kimi Code changed inventory refuses resume, and unsupported wire version reports partial',async()=>{
 const f=fixture()
 try{
  f.agent('main',[{type:'context.append_message',message:{role:'user',content:[{type:'text',text:'one'}],toolCalls:[]}}])
  f.agent('agent-0',[{type:'context.append_message',message:{role:'user',content:[{type:'text',text:'two'}],toolCalls:[]}}])
  const first=await f.v2.run('owner','project','kimi',1)
  writeFileSync(join(f.home,'sessions','wd-project','session_1','agents','main','wire.jsonl'),JSON.stringify({type:'metadata',protocol_version:'2.0',min_protocol_version:'2.0',created_at:1})+'\n')
  await assert.rejects(f.v2.run('owner','project','kimi',1,first.status.job,first.status.resume!),/source_conflict/)
  const other=fixture()
  try{other.agent('main',[])
   writeFileSync(join(other.home,'sessions','wd-project','session_1','agents','main','wire.jsonl'),JSON.stringify({type:'metadata',protocol_version:'2.0',min_protocol_version:'2.0',created_at:1})+'\n')
   const result=await other.v2.run('owner','project','kimi',1)
   assert.equal(result.status.completeness,'partial')
   const facts=await other.v2.query('owner','project','kimi',{type:'facts',job:result.status.job,kind:'failure'})
   assert.equal(facts.items[0]!.code,'invalid_kimi_code_session')
  }finally{other.close()}
 }finally{f.close()}
})

test('Kimi Code source exports through CLI and reads offline through stdio MCP',async()=>{
 const f=fixture(),client=new Client({name:'kimi-code-test',version:'1'})
 try{
  f.agent('main',[{type:'context.append_message',message:{role:'user',content:[{type:'text',text:'Kimi CLI needle'}],toolCalls:[]}}])
  const config=join(f.root,'bridge.json')
  writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['project'],outsider:[]},archive:{root:'archive',sources:{kimi:{project:'project',kind:'kimi-code',root:'kimi-home'}}}}))
  const exported=JSON.parse((await run(process.execPath,[cli,'call',config,'owner','export_v2_run',JSON.stringify({project:'project',source:'kimi'})])).stdout)
  assert.equal(exported.status.state,'published')
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'owner'],stderr:'pipe'}))
  const list=await client.callTool({name:'archive_v2_list',arguments:{project:'project',source:'kimi'}})
  const conversation=(list.structuredContent as {items:{id:string}[]}).items[0]!.id
  const search=await client.callTool({name:'archive_v2_search',arguments:{project:'project',source:'kimi',text:'Kimi CLI needle'}})
  assert.equal((search.structuredContent as {items:unknown[]}).items.length,1)
  const records=await client.callTool({name:'archive_v2_records',arguments:{project:'project',source:'kimi',conversation}})
  assert.equal((records.structuredContent as {items:unknown[]}).items.length,2)
 }finally{await client.close();f.close()}
})

test('Kimi Code archive storage failure aborts rather than publishing a lossy session',async()=>{
 const f=fixture()
 try{
  f.agent('main',[{type:'context.append_message',message:{role:'user',content:[{type:'text',text:'must survive'}],toolCalls:[]}}])
  f.v2.chunks.putText=async()=>{throw Object.assign(new Error('disk full'),{code:'ENOSPC'})}
  await assert.rejects(f.v2.run('owner','project','kimi',1),/storage_failed/)
  const listed=await f.v2.query('owner','project','kimi',{type:'list'})
  assert.equal(listed.revision,null)
 }finally{f.close()}
})

test('Kimi Code reports an incomplete session instead of silently skipping it',async()=>{
 const f=fixture()
 try{
  f.agent('main',[])
  mkdirSync(join(f.home,'sessions','wd-project','session_broken'),{mode:0o700})
  const result=await f.v2.run('owner','project','kimi',1)
  assert.equal(result.status.completeness,'partial')
  const facts=await f.v2.query('owner','project','kimi',{type:'facts',job:result.status.job,kind:'failure'})
  assert.ok(facts.items.some(item=>item.code==='incomplete_kimi_code_session'))
 }finally{f.close()}
})

test('oversized Kimi blob keeps message text and reports missing attachment',async()=>{
 const f=fixture()
 try{
  const huge=Buffer.alloc(8*1024*1024+1,1),hash=sha(huge)
  f.agent('main',[{type:'context.append_message',message:{role:'user',content:[{type:'text',text:'keep text'},{type:'image_url',imageUrl:{url:`blobref:image/png;${hash}`}}],toolCalls:[]}}],{[hash]:huge})
  const result=await f.v2.run('owner','project','kimi',1)
  assert.equal(result.status.completeness,'partial')
  const list=await f.v2.query('owner','project','kimi',{type:'list'})
  const records=await f.v2.query('owner','project','kimi',{type:'records',conversation:list.items[0]!.id})
  const text=await f.v2.query('owner','project','kimi',{type:'text',conversation:list.items[0]!.id,message:records.items[1]!.id})
  assert.equal(text.content,'keep text');assert.equal(records.items[1]!.attachments.length,0)
  const facts=await f.v2.query('owner','project','kimi',{type:'facts',job:result.status.job,kind:'missing'})
  assert.ok(facts.items.some(item=>item.code==='kimi_code_external_media_unavailable'))
 }finally{f.close()}
})

test('invalid Kimi role is a per-event failure and does not block healthy rows',async()=>{
 const f=fixture()
 try{
  f.agent('main',[
   {type:'context.append_message',message:{role:'user\0bad',content:[{type:'text',text:'bad'}],toolCalls:[]}},
   {type:'context.append_message',message:{role:'user',content:[{type:'text',text:'good'}],toolCalls:[]}},
  ])
  const result=await f.v2.run('owner','project','kimi',1)
  assert.equal(result.status.completeness,'partial')
  const list=await f.v2.query('owner','project','kimi',{type:'list'})
  const records=await f.v2.query('owner','project','kimi',{type:'records',conversation:list.items[0]!.id})
  assert.deepEqual(records.items.map(item=>item.id),['line:1','line:3'])
 }finally{f.close()}
})
