import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ExportService } from '../src/archive/export.ts'
import { ExportV2Service } from '../src/archive/export-v2.ts'
import { ArchiveStore } from '../src/archive/store.ts'
import { ChunkStoreError } from '../src/archive/chunk-store.ts'

const hash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex')
const run=promisify(execFile),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'bridge-v1-conversion-')),archive=join(root,'archive'),history=join(root,'history')
 mkdirSync(archive,{mode:0o700});chmodSync(archive,0o700);mkdirSync(history)
 const grants:Record<string,string[]>={owner:['demo'],reader:['demo'],outsider:[]}
 const sources={pi:{project:'demo',kind:'pi' as const,root:history}}
 const legacy=new ExportService(archive,grants,sources),source=legacy.configuredSource('owner','demo','pi').key
 const store=new ArchiveStore(archive,grants),v2=new ExportV2Service(archive,legacy,grants)
 return {root,archive,history,grants,source,legacy,store,v2,close:()=>rmSync(root,{recursive:true,force:true})}
}
test('explicit v1 conversion keeps original bytes, imports known and unknown membership, media and parsed raw across restart',async()=>{
 const f=fixture()
 try{
  const media=Buffer.from('legacy owned media\n'),sha=hash(media)
  const attachment={id:'file-1',fileName:'note.txt',path:`attachments/${sha}.bin`,size:media.length,sha256:sha}
  const m1={id:'m1',role:'user',timestamp:'2026-12-01T00:00:00.123456Z',content:'old needle',raw:{kind:'user',api_key:'secret'},attachments:[attachment]}
  const m2={id:'m2',role:'assistant',timestamp:null,content:'new needle',raw:{kind:'assistant'}}
  f.store.save('owner','demo',f.source,{id:'c1',title:'first',messages:[m1,m2],raw:{source:'first',password:'secret'}},{messageSemantics:'snapshot-retain'})
  const mediaDir=join(f.archive,hash('demo'),hash(f.source),'attachments')
  mkdirSync(mediaDir,{mode:0o700});writeFileSync(join(mediaDir,`${sha}.bin`),media,{mode:0o600})
  f.store.save('owner','demo',f.source,{id:'c1',title:'updated',messages:[m2],raw:{source:'updated'}},{messageSemantics:'snapshot-retain'})
  f.store.save('owner','demo',f.source,{id:'c2',title:'unknown',messages:[{id:'m3',role:'tool',timestamp:null,content:'tail',raw:{n:1}}]},{messageSemantics:'delta'})
  const legacyFile=join(f.archive,hash('demo'),hash(f.source),'archive.json')
  const before=readFileSync(legacyFile)
  const first=await f.v2.convert('owner','demo','pi',1)
  assert.equal(first.status.state,'paused');assert.equal(first.nextPosition,1)
  assert.equal((await f.v2.query('reader','demo','pi',{type:'list'})).revision,null)
  await assert.rejects(f.v2.control('reader','demo','pi','resume-token',first.status.job),/job_not_found/)
  const reopened=new ExportV2Service(f.archive,f.legacy,f.grants)
  const finished=await reopened.convert('owner','demo','pi',1,first.status.job,first.status.resume!)
  assert.equal(finished.status.state,'published');assert.equal(finished.status.completeness,'partial')
  assert.equal(finished.provenance,'v1-parsed-json')
  const repeated=await reopened.convert('owner','demo','pi',1,finished.status.job)
  assert.deepEqual(repeated,finished)
  assert.deepEqual(readFileSync(legacyFile),before)
  assert.deepEqual(readFileSync(join(mediaDir,`${sha}.bin`)),media)
  const list=await reopened.query('reader','demo','pi',{type:'list'})
  assert.deepEqual(list.items.map(x=>x.id),['c1','c2'])
  const known=await reopened.query('reader','demo','pi',{type:'records',conversation:'c1'})
  assert.deepEqual(known.items.map(x=>[x.id,x.inLatestSource]),[['m2',true],['m1',false]])
  assert.equal(known.items[1]!.attachments[0]!.sha256,sha)
  assert.equal(reopened.attachments.verify({principal:'reader',project:'demo',source:f.source},known.items[1]!.attachments[0]!),true)
  let next:string|undefined,download=Buffer.alloc(0)
  do{
   const part=await reopened.attachment('reader','demo','pi','c1','m1',0,next,5)
   download=Buffer.concat([download,Buffer.from(part.data,'base64')]);next=part.nextCursor??undefined
  }while(next)
  assert.deepEqual(download,media)
  await assert.rejects(reopened.attachment('reader','demo','pi','c1','m2',0),/record_not_found/)
  await assert.rejects(reopened.attachment('reader','demo','pi','c2','m1',0),/record_not_found/)
  await assert.rejects(reopened.attachment('outsider','demo','pi','c1','m1',0),/forbidden/)
  await assert.rejects(reopened.attachment('reader','demo','pi','c1','m1',0,'bad'),/invalid attachment cursor/)
  rmSync(join(mediaDir,`${sha}.bin`))
  assert.equal(reopened.attachments.verify({principal:'reader',project:'demo',source:f.source},known.items[1]!.attachments[0]!),true)
  const unknown=await reopened.query('reader','demo','pi',{type:'records',conversation:'c2'})
  assert.equal(unknown.items[0]!.inLatestSource,undefined)
  const text=await reopened.query('reader','demo','pi',{type:'text',conversation:'c1',message:'m1'})
  assert.equal(text.content,'old needle')
  const raw=await reopened.query('reader','demo','pi',{type:'raw',conversation:'c1',message:'m1'})
  assert.equal(JSON.parse(Buffer.from(raw.data,'base64').toString()).api_key,'[REDACTED]')
  const missing=await reopened.query('owner','demo','pi',{type:'facts',job:first.status.job,kind:'missing'})
  assert.ok(missing.items.some(x=>x.code==='v1_original_raw_bytes_unavailable'))
  await assert.rejects(reopened.convert('owner','demo','pi'),/already published/)
  f.grants.reader=[]
  await assert.rejects(reopened.query('reader','demo','pi',{type:'list'}),/forbidden/)
 }finally{f.close()}
})

test('missing legacy attachment becomes a partial fact and never a published descriptor',async()=>{
 const f=fixture()
 try{
  const bytes=Buffer.from('missing'),sha=hash(bytes)
  f.store.save('owner','demo',f.source,{id:'c',title:'missing',messages:[{id:'m',role:'user',timestamp:null,content:'text',attachments:[{id:'a',fileName:'a.bin',path:`attachments/${sha}.bin`,size:bytes.length,sha256:sha}]}]})
  const result=await f.v2.convert('owner','demo','pi')
  assert.equal(result.status.state,'published');assert.equal(result.status.completeness,'partial')
  const records=await f.v2.query('owner','demo','pi',{type:'records',conversation:'c'})
  assert.deepEqual(records.items[0]!.attachments,[])
  const facts=await f.v2.query('owner','demo','pi',{type:'facts',job:result.status.job,kind:'failure'})
  assert.equal(facts.items[0]!.code,'legacy_attachment_unavailable')
 }finally{f.close()}
})

test('published attachment pages are available through CLI and stdio MCP with owner authorization',async()=>{
 const f=fixture(),client=new Client({name:'attachment-test',version:'1'})
 try{
  const bytes=Buffer.from('a published attachment'),sha=hash(bytes)
  f.store.save('owner','demo',f.source,{id:'c',title:'media',messages:[{id:'m',role:'user',timestamp:null,content:'media',attachments:[{id:'a',fileName:'a'.repeat(4096),path:`attachments/${sha}.bin`,size:bytes.length,sha256:sha}]}]})
  const mediaDir=join(f.archive,hash('demo'),hash(f.source),'attachments')
  mkdirSync(mediaDir,{mode:0o700});writeFileSync(join(mediaDir,`${sha}.bin`),bytes,{mode:0o600})
  await f.v2.convert('owner','demo','pi')
  const config=join(f.root,'bridge.json')
  writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:f.grants,archive:{root:'archive',sources:{pi:{project:'demo',kind:'pi',root:'history'}}}}))
  const args={project:'demo',source:'pi',conversation:'c',message:'m',index:0,maxDataBytes:5}
  const first=JSON.parse((await run(process.execPath,[cli,'call',config,'owner','archive_v2_attachment',JSON.stringify(args)])).stdout) as {data:string;nextCursor:string}
  assert.equal(Buffer.from(first.data,'base64').toString(),'a pub')
  assert.ok(first.nextCursor.length<4096)
  const full=await run(process.execPath,[cli,'attachment-download',config,'owner',JSON.stringify({project:'demo',source:'pi',conversation:'c',message:'m',index:0})],{encoding:'buffer'})
  assert.deepEqual(full.stdout,bytes)
  await assert.rejects(run(process.execPath,[cli,'attachment-download',config,'outsider',JSON.stringify({project:'demo',source:'pi',conversation:'c',message:'m',index:0})],{encoding:'buffer'}),/forbidden/)
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'owner'],stderr:'pipe'}))
  const second=await client.callTool({name:'archive_v2_attachment',arguments:{...args,cursor:first.nextCursor}})
  assert.equal(Buffer.from((second.structuredContent as {data:string}).data,'base64').toString(),'lishe')
  await assert.rejects(run(process.execPath,[cli,'call',config,'outsider','archive_v2_attachment',JSON.stringify(args)]),/forbidden/)
  assert.equal(Buffer.from((await f.v2.attachment('owner','demo','pi','c','m',0)).data,'base64').toString(),bytes.toString())
  assert.equal(Buffer.from((await f.v2.attachment('owner','demo','pi','c','m',0)).data,'base64').toString(),bytes.toString())
  writeFileSync(join(f.archive,hash('demo'),hash(f.source),'v2','attachments',`${sha}.bin`),'tampered',{mode:0o600})
  await assert.rejects(f.v2.attachment('owner','demo','pi','c','m',0),/unsafe converted attachment/)
 }finally{await client.close();f.close()}
})

test('conversion preserves explicit empty and sparse latest-source membership across finalization batches',async()=>{
 const f=fixture()
 try{
  const all=Array.from({length:130},(_,i)=>({id:`m${String(i).padStart(3,'0')}`,role:'user',timestamp:null,content:`body ${i}`}))
  f.store.save('owner','demo',f.source,{id:'bulk',title:'bulk',messages:all},{messageSemantics:'snapshot-retain'})
  const latest=all.filter((_,i)=>i%2===0)
  f.store.save('owner','demo',f.source,{id:'bulk',title:'bulk',messages:latest},{messageSemantics:'snapshot-retain'})
  f.store.save('owner','demo',f.source,{id:'empty',title:'empty',messages:[{id:'retained',role:'user',timestamp:null,content:'old'}]},{messageSemantics:'snapshot-retain'})
  f.store.save('owner','demo',f.source,{id:'empty',title:'empty',messages:[]},{messageSemantics:'snapshot-retain'})
  let result=await f.v2.convert('owner','demo','pi',1)
  result=await f.v2.convert('owner','demo','pi',1,result.status.job,result.status.resume!)
  assert.equal(result.status.state,'published')
  const listing=await f.v2.query('owner','demo','pi',{type:'list'})
  const bulk=listing.items.find(x=>x.id==='bulk')!
  assert.equal(bulk.messageCount,130);assert.equal(bulk.sourceMessageCount,65);assert.equal(bulk.retainedMessageCount,65)
  const page=await f.v2.query('owner','demo','pi',{type:'records',conversation:'bulk',limit:100})
  assert.equal(page.items.length,100)
  assert.ok(page.items.slice(0,65).every(x=>x.inLatestSource===true))
  assert.ok(page.items.slice(65).every(x=>x.inLatestSource===false))
  const empty=await f.v2.query('owner','demo','pi',{type:'records',conversation:'empty'})
  assert.equal(empty.items[0]!.inLatestSource,false)
  assert.equal(listing.items.find(x=>x.id==='empty')!.sourceMessageCount,0)
 }finally{f.close()}
})

test('changed legacy snapshot refuses resume without publishing a mixed revision',async()=>{
 const f=fixture()
 try{
  for(const id of ['a','b'])f.store.save('owner','demo',f.source,{id,title:id,messages:[{id:`${id}-m`,role:'user',timestamp:null,content:id}]})
  const first=await f.v2.convert('owner','demo','pi',1)
  assert.equal(first.status.state,'paused')
  f.store.save('owner','demo',f.source,{id:'c',title:'new',messages:[{id:'c-m',role:'user',timestamp:null,content:'later'}]})
  await assert.rejects(f.v2.convert('owner','demo','pi',1,first.status.job,first.status.resume!),/source_conflict/)
  const head=await f.v2.query('owner','demo','pi',{type:'list'})
  assert.equal(head.revision,null)
 }finally{f.close()}
})

test('legacy attachment links are never followed or published',async()=>{
 const f=fixture()
 try{
  const bytes=Buffer.from('outside private bytes'),sha=hash(bytes)
  const outside=join(f.root,'outside.bin');writeFileSync(outside,bytes,{mode:0o600})
  const mediaDir=join(f.archive,hash('demo'),hash(f.source),'attachments')
  f.store.save('owner','demo',f.source,{id:'c',title:'linked',messages:[{id:'m',role:'user',timestamp:null,content:'safe',
   attachments:[{id:'a',fileName:'linked.bin',path:`attachments/${sha}.bin`,size:bytes.length,sha256:sha}]}]})
  mkdirSync(mediaDir,{mode:0o700});symlinkSync(outside,join(mediaDir,`${sha}.bin`))
  const result=await f.v2.convert('owner','demo','pi')
  assert.equal(result.status.completeness,'partial')
  const records=await f.v2.query('owner','demo','pi',{type:'records',conversation:'c'})
  assert.deepEqual(records.items[0]!.attachments,[])
  assert.equal(readFileSync(outside).toString(),'outside private bytes')
 }finally{f.close()}
})

test('unsupported parsed raw leaves text and records a partial fact',async()=>{
 const f=fixture()
 try{
  let deep:unknown='leaf'
  for(let i=0;i<140;i++)deep=[deep]
  f.store.save('owner','demo',f.source,{id:'c',title:'raw',messages:[{id:'m',role:'user',timestamp:null,content:'keep this text',raw:deep}]})
  const result=await f.v2.convert('owner','demo','pi')
  assert.equal(result.status.completeness,'partial')
  const content=await f.v2.query('owner','demo','pi',{type:'text',conversation:'c',message:'m'})
  assert.equal(content.content,'keep this text')
  const failures=await f.v2.query('owner','demo','pi',{type:'facts',job:result.status.job,kind:'failure'})
  assert.equal(failures.items[0]?.code,'legacy_raw_unconvertible')
 }finally{f.close()}
})

test('oversized legacy attachment metadata is omitted with a failure instead of blocking conversion',async()=>{
 const f=fixture()
 try{
  const media=Buffer.from('x'),sha=hash(media)
  const attachments=Array.from({length:9},(_,i)=>({id:`a${i}`,fileName:'n'.repeat(4096),path:`attachments/${sha}.bin`,size:1,sha256:sha}))
  f.store.save('owner','demo',f.source,{id:'c',title:'many',messages:[{id:'m',role:'user',timestamp:null,content:'kept',attachments}]})
  const mediaDir=join(f.archive,hash('demo'),hash(f.source),'attachments')
  mkdirSync(mediaDir,{mode:0o700});writeFileSync(join(mediaDir,`${sha}.bin`),media,{mode:0o600})
  const result=await f.v2.convert('owner','demo','pi')
  assert.equal(result.status.state,'published')
  const records=await f.v2.query('owner','demo','pi',{type:'records',conversation:'c'})
  assert.equal(records.items[0]?.content!==undefined,true)
  assert.equal(records.items[0]?.attachments.length,7)
  const facts=await f.v2.query('owner','demo','pi',{type:'facts',job:result.status.job,kind:'failure'})
  assert.ok(facts.items.some(x=>x.code==='legacy_attachment_metadata_limit'))
 }finally{f.close()}
})

test('destination text storage failure aborts without publishing a lossy revision',async()=>{
 const f=fixture()
 try{
  f.store.save('owner','demo',f.source,{id:'c',title:'kept',messages:[{id:'m',role:'user',timestamp:null,content:'must remain'}]})
  const original=f.v2.chunks.putText.bind(f.v2.chunks)
  f.v2.chunks.putText=async()=>{throw new ChunkStoreError('storage_failed')}
  await assert.rejects(f.v2.convert('owner','demo','pi'),/storage_failed/)
  assert.equal((await f.v2.query('owner','demo','pi',{type:'list'})).revision,null)
  f.v2.chunks.putText=original
  const result=await f.v2.convert('owner','demo','pi')
  assert.equal((await f.v2.query('owner','demo','pi',{type:'text',conversation:'c',message:'m'})).content,'must remain')
  assert.equal(result.status.state,'published')
 }finally{f.close()}
})

test('destination attachment storage failure aborts without publishing missing media',async()=>{
 const f=fixture()
 try{
  const media=Buffer.from('media'),sha=hash(media)
  f.store.save('owner','demo',f.source,{id:'c',title:'kept',messages:[{id:'m',role:'user',timestamp:null,content:'text',attachments:[{id:'a',fileName:'a.bin',path:`attachments/${sha}.bin`,size:media.length,sha256:sha}]}]})
  const mediaDir=join(f.archive,hash('demo'),hash(f.source),'attachments')
  mkdirSync(mediaDir,{mode:0o700});writeFileSync(join(mediaDir,`${sha}.bin`),media,{mode:0o600})
  const original=f.v2.attachments.put.bind(f.v2.attachments)
  f.v2.attachments.put=async()=>{throw Object.assign(new Error('no space'),{code:'ENOSPC'})}
  await assert.rejects(f.v2.convert('owner','demo','pi'),/storage_failed/)
  assert.equal((await f.v2.query('owner','demo','pi',{type:'list'})).revision,null)
  f.v2.attachments.put=original
  const result=await f.v2.convert('owner','demo','pi')
  const records=await f.v2.query('owner','demo','pi',{type:'records',conversation:'c'})
  assert.equal(records.items[0]?.attachments[0]?.sha256,sha)
  assert.equal(result.status.state,'published')
 }finally{f.close()}
})
