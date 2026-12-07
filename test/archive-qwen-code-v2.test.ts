import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,truncateSync,writeFileSync} from 'node:fs'
import fsPromises from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

test('Qwen export resumes and deduplicates inline bytes for offline reads',async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-qwen-')))
 try{
  const source=join(root,'qwen'),chats=join(source,'chats'),archive=join(root,'archive')
  const workspace=join(root,'project')
  mkdirSync(chats,{recursive:true,mode:0o700})
  mkdirSync(archive,{mode:0o700})
  const bytes=Buffer.from([0,1,2,255])
  const media={inlineData:{mimeType:'image/png',data:bytes.toString('base64')}}
  const session=(letter:string)=>letter.repeat(32)
  const rowFor=(sessionId:string)=>({sessionId,uuid:'first',type:'user',cwd:workspace,message:{parts:[{text:'prompt'},media,media]}})
  for(const sessionId of [session('a'),session('b')]){
   const row={...rowFor(sessionId),systemPayload:{attachmentReferences:sessionId===session('a')?[]:[{type:'resource',attachmentId:'external',mimeType:'image/png'}]}}
   writeFileSync(join(chats,sessionId+'.jsonl'),JSON.stringify(row).replace('attachmentReferences',String.raw`attachmentRefe\u0072ences`)+'\n')
  }
  const oversized=join(chats,session('f')+'.jsonl')
  writeFileSync(oversized,JSON.stringify(rowFor(session('f')))+'\n')
  truncateSync(oversized,32*1024*1024+1)
  writeFileSync(join(chats,session('e')+'.jsonl'),JSON.stringify(rowFor(session('e')))+'\n'.repeat(20002))
  const grants={owner:['demo'],outsider:[]}
  const configured={project:'demo',kind:'qwen-code' as const,root:source,workspace}
  const legacy=new ExportService(archive,grants,{qwen:configured})
  const service=new ExportV2Service(archive,legacy,grants)
  const first=await service.run('owner','demo','qwen',1)
  assert.equal(first.status.state,'paused')
  await assert.rejects(service.run('owner','demo','qwen',1,first.status.job,'A'.repeat(43)),/invalid_token/)
  const final=await service.run('owner','demo','qwen',3,first.status.job,first.status.resume!)
  assert.equal(final.status.state,'published')
  assert.equal(final.status.counts.missing,1)
  assert.equal(final.status.counts.failures,2)
  rmSync(source,{recursive:true})
  const list=await service.query('owner','demo','qwen',{type:'list'})
  const conversation=list.items[0]!.id
  const records=await service.query('owner','demo','qwen',{type:'records',conversation})
  const record=records.items[0]!
  assert.equal(record.attachments.length,1)
  assert.deepEqual(await service.attachmentBytes('owner','demo','qwen',conversation,record.id,0),bytes)
  await assert.rejects(service.attachmentBytes('outsider','demo','qwen',conversation,record.id,0),/forbidden/)
 }finally{rmSync(root,{recursive:true,force:true})}
})

test('Qwen refresh preserves native message IDs after a transcript rewrite',async t=>{
 const {service,write,workspace}=fixture(t)
 const timestamp='2026-12-08T03:00:00.123456Z'
 const first={uuid:'first',type:'user',cwd:workspace,message:{parts:[{text:'removed by the native rewrite'}]}}
 const later={uuid:'later',type:'assistant',cwd:workspace,timestamp,message:{parts:[{text:'surviving record'}]}}
 write('a',[first,later])
 await service.run('owner','demo','qwen',1)
 const list=await service.query('owner','demo','qwen',{type:'list'})
 const conversation=list.items[0]!.id
 const query={type:'records',conversation} as const
 const original=(await service.query('owner','demo','qwen',query)).items
 assert.equal(original.length,2)

 write('a',[later,later])
 const receipt=await service.run('owner','demo','qwen',1)
 assert.equal(receipt.status.counts.failures,0)
 const updated=(await service.query('owner','demo','qwen',query)).items
 assert.deepEqual(updated.map(row=>[row.id,row.inLatestSource]),[[original[1]!.id,true],[original[0]!.id,false]])
 assert.equal(updated[0]!.timestamp,timestamp)
})

test('Qwen resumes selected pages without reopening checkpointed or foreign transcripts',async t=>{
 const {service,write,workspace,source}=fixture(t)
 for(const letter of ['a','b','c']){
  write(letter,[{uuid:'first',type:'user',cwd:letter==='c'?workspace+'-other':workspace}])
 }
 const first=await service.run('owner','demo','qwen',1)
 assert.equal(first.status.state,'paused')
 const opened:string[]=[]
 const original=fsPromises.open
 fsPromises.open=async (...args:Parameters<typeof original>)=>{
  if(typeof args[0]==='string'&&args[0].startsWith(join(source,'chats')+'/'))opened.push(args[0])
  return original(...args)
 }
 syncBuiltinESMExports()
 try{
  const resumed=await service.run('owner','demo','qwen',1,first.status.job,first.status.resume!)
  assert.equal(resumed.status.state,'published')
  assert.deepEqual(opened,[join(source,'chats','b'.repeat(32)+'.jsonl')])
 }finally{
  fsPromises.open=original
  syncBuiltinESMExports()
 }
})

test('Qwen isolates two workspaces sharing a native directory and reports managed journals',async t=>{
 const {service,write,workspace}=fixture(t)
 write('a',[{uuid:'local',type:'user',cwd:workspace,message:{parts:[{text:'intended workspace'}]}}])
 write('b',[{uuid:'foreign',type:'user',cwd:workspace+'-other',message:{parts:[{text:'other workspace'}]}}])
 write('c',[{uuid:'managed',type:'system',cwd:workspace,subtype:'session_execution_engine',systemPayload:{version:1,engine:'managed'}}])
 const receipt=await service.run('owner','demo','qwen',10)
 assert.equal(receipt.status.counts.missing,1)
 const facts=await service.query('owner','demo','qwen',{type:'facts',job:receipt.status.job,kind:'missing'})
 assert.deepEqual(facts.items,[{capability:'history',code:'qwen_code_managed_history_unavailable'}])
 const list=await service.query('owner','demo','qwen',{type:'list'})
 assert.deepEqual(list.items.map(item=>item.title),['a'.repeat(32)])
 const foreign=await service.query('owner','demo','qwen',{type:'search',text:'other workspace'})
 assert.deepEqual(foreign.items,[])
})

test('Qwen projects native titles and redacted structured tool results and reports declared artifacts',async t=>{
 const {service,write,workspace}=fixture(t)
 write('a',[
  {uuid:'title',type:'system',cwd:workspace,subtype:'custom_title',systemPayload:{customTitle:'Native title',titleSource:'user'}},
  {uuid:'tool',type:'tool_result',cwd:workspace,message:{parts:[{functionResponse:{name:'test',response:{result:'tool result',apiKey:'fixture-value'}}}]}},
  {uuid:'artifact',type:'system',cwd:workspace,subtype:'session_artifact_snapshot',systemPayload:{artifacts:[{kind:'image',storage:'workspace',workspacePath:'picture.png'}]}},
 ])
 const result=await service.run('owner','demo','qwen',1)
 const list=await service.query('owner','demo','qwen',{type:'list'})
 assert.equal(list.items[0]!.title,'Native title')
 const text=await service.query('owner','demo','qwen',{type:'text',conversation:list.items[0]!.id,message:'tool'})
 assert.match(text.content,/tool result/)
 assert.match(text.content,/\[REDACTED\]/)
 assert.doesNotMatch(text.content,/fixture-value/)
 assert.equal(result.status.counts.missing,1)
})

test('Qwen tool arguments do not count as session attachment references',async t=>{
 const {service,write,workspace}=fixture(t)
 write('a',[{uuid:'tool',type:'assistant',cwd:workspace,message:{parts:[{functionCall:{name:'test',args:{resourceLinks:['ordinary input']}}}]}}])
 const result=await service.run('owner','demo','qwen',1)
 assert.equal(result.status.counts.missing,0)
})

test('Qwen reports artifact references retained in native tool results',async t=>{
 const {service,write,workspace}=fixture(t)
 write('a',[{uuid:'tool',type:'tool_result',cwd:workspace,
  toolCallResult:{artifacts:[{kind:'image',workspacePath:'tool-output.png'}]}}])
 const result=await service.run('owner','demo','qwen',1)
 assert.equal(result.status.completeness,'partial')
 assert.equal(result.status.counts.missing,1)
})

test('a rejected repeated Qwen title record cannot replace the accepted title',async t=>{
 const {service,write,workspace}=fixture(t)
 const title=(customTitle:string)=>({uuid:'one-title',type:'system',cwd:workspace,
  subtype:'custom_title',systemPayload:{customTitle}})
 write('a',[title('Accepted title'),title('Conflicting title')])
 const result=await service.run('owner','demo','qwen',1)
 assert.equal(result.status.counts.failures,1)
 const list=await service.query('owner','demo','qwen',{type:'list'})
 assert.equal(list.items[0]!.title,'Accepted title')
})

test('Qwen does not expose pre-authorization filenames or accept duplicate header identifiers',async t=>{
 const {service,source,workspace}=fixture(t)
 const sessionId='a'.repeat(32),otherId='b'.repeat(32)
 const path=join(source,'chats',sessionId+'.jsonl')
 const head=(id:string)=>JSON.stringify({sessionId:id,uuid:'one',cwd:workspace,type:'user'})
 writeFileSync(path,head(sessionId)+'\n')
 truncateSync(path,32*1024*1024+1)
 writeFileSync(join(source,'chats',otherId+'.jsonl'),head(otherId).slice(0,-1)+',"cwd":'+JSON.stringify(workspace)+'}\n')
 const result=await service.run('owner','demo','qwen',10)
 const list=await service.query('owner','demo','qwen',{type:'list'})
 assert.deepEqual(list.items,[])
 const failures=await service.query('owner','demo','qwen',{type:'facts',job:result.status.job,kind:'failure'})
 assert.equal(failures.items.length,2)
 assert.ok(failures.items.every(fact=>fact.record===''))
})

test('Qwen workspace config exports via CLI and serves offline through stdio MCP',async t=>{
 const {root,source,archive,write,workspace}=fixture(t)
 write('a',[{uuid:'cli',type:'user',cwd:workspace,message:{parts:[{text:'offline Qwen fixture'}]}}])
 const config=join(root,'bridge.json'),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
 const selection={project:'demo',source:'qwen'}
 writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['demo']},archive:{root:archive,sources:{
  qwen:{project:'demo',kind:'qwen-code',root:source,workspace}
 }}}))
 const {stdout}=await promisify(execFile)(process.execPath,[cli,'call',config,'owner','export_v2_run',JSON.stringify(selection)])
 assert.equal(JSON.parse(stdout).status.completeness,'complete')
 rmSync(source,{recursive:true})
 const client=new Client({name:'qwen-offline-test',version:'1'})
 try{
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'owner'],stderr:'pipe'}))
  const result=await client.callTool({name:'archive_v2_search',arguments:{...selection,text:'offline Qwen fixture'}})
  assert.equal(result.isError,undefined)
  assert.equal((result.structuredContent as {items:{message:string}[]}).items[0]!.message,'cli')
 }finally{await client.close()}
})

function fixture(t:import('node:test').TestContext){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-qwen-')))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const source=join(root,'qwen'),workspace=join(root,'workspace'),chats=join(source,'chats'),archive=join(root,'archive')
 mkdirSync(chats,{recursive:true,mode:0o700})
 mkdirSync(archive,{mode:0o700})
 const grants={owner:['demo']}
 const configured={project:'demo',kind:'qwen-code' as const,root:source,workspace}
 const legacy=new ExportService(archive,grants,{qwen:configured})
 return {root,source,archive,workspace,service:new ExportV2Service(archive,legacy,grants),write(letter:string,rows:readonly object[]){
  const sessionId=letter.repeat(32)
  writeFileSync(join(chats,sessionId+'.jsonl'),rows.map(row=>JSON.stringify({sessionId,...row})).join('\n')+'\n')
 }}
}
