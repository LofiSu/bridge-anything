import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

function setup(){
 const base=realpathSync(mkdtempSync(join(tmpdir(),'bridge-crush-show-'))),archive=join(base,'archive'),history=join(base,'history')
 mkdirSync(archive,{mode:0o700});mkdirSync(history)
 const grants={owner:['demo'],reader:['demo'],outsider:[]},legacy=new ExportService(archive,grants,{crush:{project:'demo',kind:'crush-show-json',root:history}})
 return {base,archive,history,legacy,grants,v2:new ExportV2Service(archive,legacy,grants),close:()=>rmSync(base,{recursive:true,force:true})}
}
function show(id:string){return {meta:{id:'short-hash',uuid:id,title:'Crush title',created:'2026-01-01T00:00:00Z',modified:'2026-01-01T00:01:00Z',accessToken:'private'},messages:[
 {id:'m1',role:'user',created:'2026-01-01T00:00:00Z',parts:[{type:'text',text:'Crush needle'}]},
 {id:'m2',role:'assistant',created:'2026-01-01T00:00:01Z',parts:[{type:'reasoning',thinking:'thinking'},{type:'tool_call',tool_call_id:'c1',name:'read_file',input:'{}'},{type:'image_url',url:'https://example.invalid/image'}]},
 {id:'m3',role:'tool',created:'2026-01-01T00:00:02Z',parts:[{type:'tool_result',tool_call_id:'c1',content:'tool body',mime_type:'image/png'}]},
]}}
test('Crush show JSON preserves ordered messages and filtered raw with explicit loss facts',async()=>{
 const f=setup();try{
  writeFileSync(join(f.history,'session.json'),JSON.stringify(show('native-uuid')))
  assert.equal(f.v2.sources('owner','demo').sources[0]?.kind,'crush-show-json')
  const result=await f.v2.run('owner','demo','crush');assert.equal(result.status.state,'published');assert.equal(result.status.completeness,'partial')
  const listed=await f.v2.query('reader','demo','crush',{type:'list'}),id=listed.items[0]!.id
  assert.match(id,/native-uuid#file:/);assert.equal(listed.items[0]?.title,'Crush title')
  assert.deepEqual((await f.v2.query('reader','demo','crush',{type:'records',conversation:id})).items.map(x=>x.role),['user','assistant','tool'])
  assert.match((await f.v2.query('reader','demo','crush',{type:'text',conversation:id,message:'m1'})).content,/needle/)
  const raw=await f.v2.query('reader','demo','crush',{type:'raw',conversation:id});const value=Buffer.from(raw.data,'base64').toString()
  assert.match(value,/\[REDACTED\]/);assert.doesNotMatch(value,/private/)
  assert.equal((await f.v2.query('owner','demo','crush',{type:'facts',job:result.status.job,kind:'missing'})).items[0]?.code,'crush_show_json_is_lossy')
  assert.equal((await new ExportV2Service(f.archive,f.legacy,f.grants).query('reader','demo','crush',{type:'list'})).items.length,1)
  await assert.rejects(f.v2.query('outsider','demo','crush',{type:'list'}),/forbidden/)
 }finally{f.close()}
})
test('Crush show pagination reports bad files and rejects changed bytes on resume',async()=>{
 const f=setup();try{
  writeFileSync(join(f.history,'a.json'),JSON.stringify(show('a')));writeFileSync(join(f.history,'b.json'),'{broken')
  const first=await f.v2.run('owner','demo','crush',1);assert.equal(first.nextPosition,1)
  const last=await f.v2.run('owner','demo','crush',1,first.status.job,first.status.resume!);assert.equal(last.status.state,'published')
  assert.equal((await f.v2.query('owner','demo','crush',{type:'facts',job:last.status.job,kind:'failure'})).items[0]?.code,'invalid_crush_show_json')
  const next=await f.v2.run('owner','demo','crush',1)
  writeFileSync(join(f.history,'b.json'),JSON.stringify(show('changed')))
  await assert.rejects(f.v2.run('owner','demo','crush',1,next.status.job,next.status.resume!),/fingerprint|source/i)
 }finally{f.close()}
})
test('Crush show rejects symlinked JSON source',async()=>{
 const f=setup();try{writeFileSync(join(f.base,'outside.json'),JSON.stringify(show('outside')));symlinkSync(join(f.base,'outside.json'),join(f.history,'inside.json'));await assert.rejects(f.v2.run('owner','demo','crush'),/unsafe/i)}finally{f.close()}
})
test('Crush show deduplicates identical UUID snapshots and reports divergent ones',async()=>{
 const f=setup();try{
  writeFileSync(join(f.history,'a.json'),JSON.stringify(show('same')))
  writeFileSync(join(f.history,'b.json'),JSON.stringify(show('same')))
  const changed=show('same');Object.assign(changed.messages[0]!.parts[0]!,{text:'changed'});writeFileSync(join(f.history,'c.json'),JSON.stringify(changed))
  writeFileSync(join(f.history,'d.json'),JSON.stringify(changed))
  let page=await f.v2.run('owner','demo','crush',1)
  while(page.nextPosition!==null)page=await f.v2.run('owner','demo','crush',1,page.status.job,page.status.resume!)
  assert.equal((await f.v2.query('owner','demo','crush',{type:'list'})).items.length,2)
  assert.equal((await f.v2.query('owner','demo','crush',{type:'facts',job:page.status.job,kind:'failure'})).items[0]?.code,'conflicting_crush_show_snapshot')
 }finally{f.close()}
})
test('Crush show rejects malformed known part fields per file without blocking valid exports',async()=>{
 const f=setup();try{
  writeFileSync(join(f.history,'a.json'),JSON.stringify(show('valid')))
  const invalid=show('bad');(invalid.messages[0]!.parts[0] as {text:unknown}).text=42
  writeFileSync(join(f.history,'b.json'),JSON.stringify(invalid))
  let page=await f.v2.run('owner','demo','crush',1)
  while(page.nextPosition!==null)page=await f.v2.run('owner','demo','crush',1,page.status.job,page.status.resume!)
  assert.equal((await f.v2.query('owner','demo','crush',{type:'list'})).items.length,1)
  assert.equal((await f.v2.query('owner','demo','crush',{type:'facts',job:page.status.job,kind:'failure'})).items[0]?.code,'invalid_crush_show_json')
 }finally{f.close()}
})
