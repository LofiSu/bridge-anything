import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { geminiInventory, GeminiReplay, rawSource, verifyGeminiFile } from '../src/archive/catalog-gemini-parser.ts'
import { serializeJsonTokens } from '../src/archive/json-stream.ts'

const metadata={sessionId:'session-full-id',projectHash:'hash',summary:'fixture'}
function fixture(){const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-gemini-test-')));return {root,close:()=>rmSync(root,{recursive:true,force:true})}}
async function replay(path:string,root:string){const file=geminiInventory(root).files.find(item=>item.relative===path.split('/').at(-1))!;const reader=new GeminiReplay();await reader.load(file,root);return {file,reader}}

test('Gemini JSONL replays updates, result masking, ordering and rewind in physical event order',async()=>{
 const f=fixture()
 try{
  const path=join(f.root,'session-2026-01-01T00-00-12345678.jsonl')
  writeFileSync(path,[metadata,{$set:{messages:[{id:'a',type:'user',content:'A'},{id:'b',type:'gemini',content:'old',toolCalls:[{id:'tool',result:'secret',name:'read'}]},{id:'c',type:'user',content:'C'}]}},{$patch:{updates:[{id:'b',content:'new',toolCalls:[{id:'tool',result:'masked',name:'changed'}]}],orderIds:['c','b','c']}},{$patch:{removeIds:['a']}},{id:'d',type:'warning',content:'D'},{$rewindTo:'d'}].map(value=>JSON.stringify(value)).join('\n')+'\n')
  const {file,reader}=await replay(path,f.root)
  try{
   assert.deepEqual([...reader.messages()].map(x=>x.id),['c','b'])
   const b=[...reader.messages()][1]!
   assert.equal(b.content,'new')
   assert.deepEqual(b.toolCalls,[{id:'tool',result:'masked',name:'read'}])
   const buffers:Buffer[]=[]
   for await(const chunk of serializeJsonTokens(rawSource(file)))buffers.push(Buffer.from(chunk))
   assert.equal((JSON.parse(Buffer.concat(buffers).toString()) as unknown[]).length,6)
  }finally{reader.close()}
 }finally{f.close()}
})

test('Gemini rejects source mutation and symlink inventory',async()=>{
 const f=fixture()
 try{
  const path=join(f.root,'session-2026-01-01T00-00-12345678.json');writeFileSync(path,JSON.stringify({...metadata,messages:[]}))
  const file=geminiInventory(f.root).files[0]!
  writeFileSync(path,JSON.stringify({...metadata,messages:[{id:'x'}]}))
  assert.throws(()=>verifyGeminiFile(file,f.root),/source changed|source size/)
  mkdirSync(join(f.root,'nested'));symlinkSync(path,join(f.root,'nested','link.json'))
  assert.throws(()=>geminiInventory(f.root),/source link/)
 }finally{f.close()}
})

test('Gemini v2 publishes replayed text and keeps a masked tool result in active raw',async()=>{
 const f=fixture()
 try{
  const { ExportService }=await import('../src/archive/export.ts')
  const { ExportV2Service }=await import('../src/archive/export-v2.ts')
  const archive=join(f.root,'archive'),history=join(f.root,'history');mkdirSync(archive,{mode:0o700});mkdirSync(history)
  writeFileSync(join(history,'session-2026-01-01T00-00-12345678.jsonl'),[metadata,{id:'u',type:'user',content:'hello'},{id:'a',type:'gemini',content:'before',toolCalls:[{id:'tool',result:'secret'}]},{$patch:{id:'a',content:'after',toolCalls:[{id:'tool',result:'masked'}]}}].map(value=>JSON.stringify(value)).join('\n')+'\n')
  const v1=new ExportService(archive,{owner:['demo']},{gemini:{project:'demo',kind:'gemini-cli',root:history}})
  const v2=new ExportV2Service(archive,v1,{owner:['demo']})
  const result=await v2.run('owner','demo','gemini',1)
  assert.equal(result.status.state,'published')
  const list=await v2.query('owner','demo','gemini',{type:'list'})
  assert.equal(list.items.length,1)
  const conversation=list.items[0]!.id
  const records=await v2.query('owner','demo','gemini',{type:'records',conversation})
  assert.equal(records.items.length,2)
  const answer=records.items.find(item=>item.id==='a')!
  const page=await v2.query('owner','demo','gemini',{type:'text',conversation,message:answer.id})
  assert.equal(page.content,'after')
  const raw=await v2.query('owner','demo','gemini',{type:'raw',conversation,message:answer.id})
  assert.match(Buffer.from(raw.data,'base64').toString(),/masked/)
  assert.doesNotMatch(Buffer.from(raw.data,'base64').toString(),/secret/)
 }finally{f.close()}
})

test('Gemini v2 cannot publish unknown structured events as complete',async()=>{
 const f=fixture()
 try{
  const { ExportService }=await import('../src/archive/export.ts')
  const { ExportV2Service }=await import('../src/archive/export-v2.ts')
  const archive=join(f.root,'archive'),history=join(f.root,'history');mkdirSync(archive,{mode:0o700});mkdirSync(history)
  writeFileSync(join(history,'session-2026-01-01T00-00-12345678.jsonl'),[JSON.stringify(metadata),'{"$futureEvent":{"op":"erase","id":"a"}}',JSON.stringify({id:'a',type:'user',content:'hello'})].join('\n')+'\n')
  const service=new ExportV2Service(archive,new ExportService(archive,{owner:['demo']},{gemini:{project:'demo',kind:'gemini-cli',root:history}}),{owner:['demo']})
  const result=await service.run('owner','demo','gemini',1)
  assert.equal(result.status.state,'published')
  assert.equal(result.status.completeness,'partial')
  assert.ok(result.status.counts.failures>0)
 }finally{f.close()}
})

test('Gemini v2 diagnoses JSONL numeric overflow without publishing changed raw',async()=>{
 const f=fixture()
 try{
  const { ExportService }=await import('../src/archive/export.ts')
  const { ExportV2Service }=await import('../src/archive/export-v2.ts')
  const archive=join(f.root,'archive'),history=join(f.root,'history');mkdirSync(archive,{mode:0o700});mkdirSync(history)
  writeFileSync(join(history,'session-2026-01-01T00-00-12345678.jsonl'),[JSON.stringify(metadata),'{"id":"m","type":"user","content":"hi","tokens":1e400}'].join('\n')+'\n')
  const service=new ExportV2Service(archive,new ExportService(archive,{owner:['demo']},{gemini:{project:'demo',kind:'gemini-cli',root:history}}),{owner:['demo']})
  const result=await service.run('owner','demo','gemini',1)
  assert.equal(result.status.state,'published')
  assert.equal(result.status.completeness,'partial')
  assert.ok(result.status.counts.failures>0)
  assert.equal(result.status.counts.messages,0)
 }finally{f.close()}
})

test('Gemini physical JSONL raw retains numeric lexemes',async()=>{
 const f=fixture()
 try{
  writeFileSync(join(f.root,'session-2026-01-01T00-00-12345678.jsonl'),'{"id":"m","tokens":1e400}\n')
  const file=geminiInventory(f.root).files[0]!,buffers:Buffer[]=[]
  for await(const chunk of serializeJsonTokens(rawSource(file)))buffers.push(Buffer.from(chunk))
  assert.equal(Buffer.concat(buffers).toString(),'[{"id":"m","tokens":1e400}]')
 }finally{f.close()}
})

test('Gemini accepts a bounded JSONL record larger than one stream chunk',async()=>{
 const f=fixture()
 try{
  const path=join(f.root,'session-2026-01-01T00-00-12345678.jsonl')
  writeFileSync(path,[metadata,{id:'m',type:'user',content:'x'.repeat(100000)}].map(value=>JSON.stringify(value)).join('\n')+'\n')
  const {reader}=await replay(path,f.root)
  try{assert.equal([...reader.messages()][0]?.content,'x'.repeat(100000))}finally{reader.close()}
 }finally{f.close()}
})

test('Gemini rejects symlink in configured root ancestry before resolving it',()=>{
 const f=fixture()
 try{
  const allowed=join(f.root,'allowed'),outside=join(f.root,'outside'),chats=join(outside,'chats')
  mkdirSync(allowed);mkdirSync(outside);mkdirSync(chats)
  writeFileSync(join(chats,'session-2026-01-01T00-00-12345678.jsonl'),JSON.stringify(metadata)+'\n')
  symlinkSync(outside,join(allowed,'link'))
  assert.throws(()=>geminiInventory(join(allowed,'link','chats')),/source link/)
 }finally{f.close()}
})

test('Gemini inventory skips unrelated JSON before reading or fingerprinting it',()=>{
 const f=fixture()
 try{
  const chat=join(f.root,'session-2026-01-01T00-00-12345678.jsonl')
  writeFileSync(chat,JSON.stringify(metadata)+'\n')
  writeFileSync(join(f.root,'settings.json'),'{"secret":"one"}')
  const first=geminiInventory(f.root)
  assert.deepEqual(first.files.map(file=>file.relative),['session-2026-01-01T00-00-12345678.jsonl'])
  writeFileSync(join(f.root,'settings.json'),'{"secret":"two"}')
  const second=geminiInventory(f.root)
  assert.equal(first.fingerprint,second.fingerprint)
 }finally{f.close()}
})
