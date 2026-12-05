import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {chmodSync,mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

function setup(){
 const base=realpathSync(mkdtempSync(join(tmpdir(),'bridge-vibe-'))),history=join(base,'history'),archive=join(base,'archive')
 mkdirSync(history,{mode:0o700});mkdirSync(archive,{mode:0o700})
 const grants={owner:['demo'],reader:['demo'],outsider:[]},legacy=new ExportService(archive,grants,{vibe:{project:'demo',kind:'vibe-legacy-folder',root:history}})
 const add=(name:string,body:string)=>{const directory=join(history,`session_2026_${name}`),attachments=join(directory,'attachments')
  mkdirSync(directory,{mode:0o700});mkdirSync(attachments,{mode:0o700})
  const image=Buffer.from('png bytes'),file=join(attachments,`${createHash('sha1').update(image).digest('hex')}.png`)
  writeFileSync(file,image)
  writeFileSync(join(directory,'meta.json'),JSON.stringify({session_id:name,title:`Vibe ${name}`,total_messages:2,start_time:'2026-01-01T00:00:00Z'}))
  writeFileSync(join(directory,'messages.jsonl'),[
   JSON.stringify({role:'system',content:'system physical'}),
   JSON.stringify({role:'user',message_id:`m-${name}`,content:body,images:[{alias:'pic.png',mime_type:'image/png',source:{kind:'file',path:file}}],tool_calls:[{id:'t1',function:{name:'read',arguments:'{}'}}]})
  ].join('\n')+'\n')
  return {directory,file}
 }
 return {base,history,archive,grants,legacy,add,v2:new ExportV2Service(archive,legacy,grants),close:()=>rmSync(base,{recursive:true,force:true})}
}
test('Vibe physical history pages system and user records with archived image bytes',async()=>{
 const f=setup();try{
  f.add('a','Vibe needle');f.add('b','second')
  assert.equal(f.v2.sources('owner','demo').sources[0]?.kind,'vibe-legacy-folder')
  const first=await f.v2.run('owner','demo','vibe',1);assert.equal(first.nextPosition,1)
  const last=await f.v2.run('owner','demo','vibe',1,first.status.job,first.status.resume!)
  assert.equal(last.status.state,'published');assert.equal(last.status.completeness,'complete')
  const listed=await f.v2.query('reader','demo','vibe',{type:'list'});assert.equal(listed.items.length,2)
  const a=listed.items.find(item=>item.title==='Vibe a')!.id
  const records=await f.v2.query('reader','demo','vibe',{type:'records',conversation:a})
  assert.deepEqual(records.items.map(x=>x.role),['system','user'])
  assert.match((await f.v2.query('reader','demo','vibe',{type:'text',conversation:a,message:'m-a'})).content,/needle/)
  assert.equal(records.items[1]?.attachments.length,1)
  const raw=await f.v2.query('reader','demo','vibe',{type:'raw',conversation:a,message:'m-a'})
  assert.match(Buffer.from(raw.data,'base64').toString(),/tool_calls/)
  await assert.rejects(f.v2.query('outsider','demo','vibe',{type:'list'}),/forbidden/)
 }finally{f.close()}
})
test('Vibe changed source rejects resume and group-writable root is unsafe',async()=>{
 const f=setup();try{
  const source=f.add('a','one');f.add('b','two')
  const first=await f.v2.run('owner','demo','vibe',1)
  writeFileSync(source.file,'changed png bytes')
  await assert.rejects(f.v2.run('owner','demo','vibe',1,first.status.job,first.status.resume!),/fingerprint|source/i)
  chmodSync(f.history,0o770)
  await assert.rejects(f.v2.run('owner','demo','vibe'),/private|unsafe/i)
 }finally{f.close()}
})
test('Vibe duplicate legacy IDs keep divergent snapshots and redact tool arguments',async()=>{
 const f=setup();try{
  f.add('same','one')
  const second=f.add('other','two')
  writeFileSync(join(second.directory,'meta.json'),JSON.stringify({session_id:'same',title:'Vibe second',total_messages:2}))
  writeFileSync(join(second.directory,'messages.jsonl'),[
   JSON.stringify({role:'user',message_id:'m-other',content:'two',tool_calls:[{id:'t1',function:{name:'read',arguments:'{"api_key":"secret-value"}'}},{id:'t2',function:{name:'shell',arguments:'"sk-secret"'}}]})
  ].join('\n')+'\n')
  let result=await f.v2.run('owner','demo','vibe',1)
  while(result.nextPosition!==null)result=await f.v2.run('owner','demo','vibe',1,result.status.job,result.status.resume!)
  assert.equal(result.status.state,'published');assert.equal(result.status.completeness,'partial')
  const listed=await f.v2.query('reader','demo','vibe',{type:'list'});assert.equal(listed.items.length,2)
  const secondId=listed.items.find(item=>item.title==='Vibe second')!.id
  const raw=await f.v2.query('reader','demo','vibe',{type:'raw',conversation:secondId,message:'m-other'})
  assert.doesNotMatch(Buffer.from(raw.data,'base64').toString(),/secret-value/)
  assert.doesNotMatch(Buffer.from(raw.data,'base64').toString(),/sk-secret/)
  assert.equal((await f.v2.query('owner','demo','vibe',{type:'facts',job:result.status.job,kind:'failure'})).items[0]?.code,'conflicting_vibe_legacy_snapshot')
 }finally{f.close()}
})
