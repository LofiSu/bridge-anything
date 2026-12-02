import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'
import {grokBuildInventory} from '../src/archive/catalog-grok-build-producer.ts'

function setup(){
 const base=realpathSync(mkdtempSync(join(tmpdir(),'bridge-grok-build-'))),archive=join(base,'archive'),history=join(base,'history')
 mkdirSync(archive,{mode:0o700});mkdirSync(history,{mode:0o700});mkdirSync(join(history,'sessions'))
 const grants={owner:['demo'],reader:['demo'],outsider:[]},legacy=new ExportService(archive,grants,{grok:{project:'demo',kind:'grok-build',root:history}})
 return {base,archive,history,legacy,grants,v2:new ExportV2Service(archive,legacy,grants),close:()=>rmSync(base,{recursive:true,force:true})}
}
function session(root:string,bucket:string,id:string,updates:unknown[],cache?:unknown[]){
 const path=join(root,'sessions',bucket,id);mkdirSync(path,{recursive:true})
 writeFileSync(join(path,'summary.json'),JSON.stringify({info:{id,cwd:'/synthetic'},generated_title:'Grok Build title',created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',authToken:'secret'}))
 writeFileSync(join(path,'updates.jsonl'),updates.map(row=>typeof row==='string'?row:JSON.stringify(row)).join('\n')+'\n')
 if(cache)writeFileSync(join(path,'chat_history.jsonl'),cache.map(row=>JSON.stringify(row)).join('\n')+'\n')
 return path
}
const line=(id:string,tag:string,text:string)=>({timestamp:1767225600,method:'session/update',params:{sessionId:id,update:{sessionUpdate:tag,content:{type:'text',text}}}})
test('Grok Build exports physical update history, filtered summary and cache, and read-only offline queries',async()=>{
 const f=setup();try{
  const path=session(f.history,'cwd-a','s1',[line('s1','user_message_chunk','needle from Grok Build'),line('s1','agent_message_chunk','answer')],[{role:'user',apiKey:'secret',content:'cache'}])
  assert.equal(f.v2.sources('owner','demo').sources[0]?.kind,'grok-build')
  const result=await f.v2.run('owner','demo','grok');assert.equal(result.status.state,'published')
  const listed=await f.v2.query('reader','demo','grok',{type:'list'});assert.equal(listed.items[0]?.id,'cwd-a/s1');assert.equal(listed.items[0]?.title,'Grok Build title')
  const records=await f.v2.query('reader','demo','grok',{type:'records',conversation:'cwd-a/s1'})
  assert.deepEqual(records.items.map(row=>row.role),['user','assistant'])
  assert.match((await f.v2.query('reader','demo','grok',{type:'text',conversation:'cwd-a/s1',message:'line:1'})).content,/needle/)
  const raw=await f.v2.query('reader','demo','grok',{type:'raw',conversation:'cwd-a/s1'})
  const source=Buffer.from(raw.data,'base64').toString();assert.match(source,/\[REDACTED\]/);assert.doesNotMatch(source,/secret/)
  assert.equal((await new ExportV2Service(f.archive,f.legacy,f.grants).query('reader','demo','grok',{type:'list'})).items.length,1)
  await assert.rejects(f.v2.query('outsider','demo','grok',{type:'list'}),/forbidden/)
  assert.equal(typeof path,'string')
 }finally{f.close()}
})
test('Grok Build pagination retains duplicate native IDs by cwd bucket and reports damaged update lines',async()=>{
 const f=setup();try{
  session(f.history,'a','s1',[line('s1','user_message_chunk','first'),'{bad'])
  session(f.history,'b','s1',[line('s1','user_message_chunk','second')])
  const first=await f.v2.run('owner','demo','grok',1);assert.equal(first.nextPosition,1)
  const last=await f.v2.run('owner','demo','grok',1,first.status.job,first.status.resume!);assert.equal(last.status.state,'published')
  const listed=await f.v2.query('owner','demo','grok',{type:'list'});assert.deepEqual(listed.items.map(x=>x.id),['a/s1','b/s1'])
  assert.equal((await f.v2.query('owner','demo','grok',{type:'facts',job:last.status.job,kind:'failure'})).items[0]?.code,'invalid_grok_build_update')
  const next=await f.v2.run('owner','demo','grok',1)
  writeFileSync(join(f.history,'sessions','b','s1','updates.jsonl'),JSON.stringify(line('s1','user_message_chunk','changed'))+'\n')
  await assert.rejects(f.v2.run('owner','demo','grok',1,next.status.job,next.status.resume!),/fingerprint|source/i)
 }finally{f.close()}
})
test('Grok Build refuses a symlinked session summary',async()=>{
 const f=setup();try{
  const path=session(f.history,'a','s1',[line('s1','user_message_chunk','x')])
  rmSync(join(path,'summary.json'));writeFileSync(join(f.base,'outside.json'),'{}');symlinkSync(join(f.base,'outside.json'),join(path,'summary.json'))
  await assert.rejects(f.v2.run('owner','demo','grok'),/unsafe/i)
 }finally{f.close()}
})
test('invalid UTF-8 in one physical row preserves earlier updates and reports bad cache rows',async()=>{
 const f=setup();try{
  const path=session(f.history,'a','s1',[line('s1','user_message_chunk','valid before torn row')])
  writeFileSync(join(path,'updates.jsonl'),Buffer.concat([Buffer.from(JSON.stringify(line('s1','user_message_chunk','valid before torn row'))+'\n'),Buffer.from([0xff,10])]))
  writeFileSync(join(path,'chat_history.jsonl'),Buffer.from([0xff,10]))
  const result=await f.v2.run('owner','demo','grok')
  assert.equal(result.status.state,'published');assert.equal(result.status.completeness,'partial')
  assert.equal((await f.v2.query('owner','demo','grok',{type:'records',conversation:'a/s1'})).items.length,1)
  assert.deepEqual((await f.v2.query('owner','demo','grok',{type:'facts',job:result.status.job,kind:'failure'})).items.map(f=>f.code),['invalid_grok_build_update','invalid_grok_build_chat_cache'])
 }finally{f.close()}
})
test('bounded inventory accepts 256 long native paths with summary, updates and cache',()=>{
 const f=setup();try{
  const bucket='b'.repeat(180)
  for(let i=0;i<256;i++)session(f.history,bucket,`session-${String(i).padStart(3,'0')}-${'x'.repeat(150)}`,[line(`session-${String(i).padStart(3,'0')}-${'x'.repeat(150)}`,'user_message_chunk','x')],[{role:'user'}])
  assert.equal(grokBuildInventory(f.history).sessions.length,256)
 }finally{f.close()}
})
