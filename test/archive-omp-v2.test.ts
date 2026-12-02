import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

const header={type:'session',version:3,id:'omp-session',timestamp:'2026-01-01T00:00:00.000Z',cwd:'/synthetic',title:'Header title'}
const entry=(id:string,role:string,message:object)=>({type:'message',id,parentId:null,timestamp:'2026-01-01T00:00:00.000Z',message:{role,...message}})
function slot(){const value={type:'title',v:1,title:'OMP title',source:'auto',updatedAt:'2026-01-01T00:00:00.000Z',pad:''};value.pad=' '.repeat(255-Buffer.byteLength(JSON.stringify(value)));return value}
function journal(){return [
 slot(),header,
 entry('u1','user',{content:[{type:'text',text:'needle from OMP'}]}),
 entry('py','pythonExecution',{code:'print(1)',output:'1'}),
 entry('files','fileMention',{files:[{path:'/outside/private',content:'file body'}]}),
 {type:'compaction',id:'comp',parentId:'files',timestamp:'2026-01-01T00:00:00.000Z',firstKeptEntryId:'u1',tokensBefore:123,summary:'older physical history'},
 {type:'title_change',id:'old-title',parentId:'comp',timestamp:'2026-01-01T00:00:00.000Z',title:'Historical rename',source:'user'},
 {type:'model_usage',id:'usage',tokens:123},
].map(x=>JSON.stringify(x)).join('\n')+'\n'}
function setup(){
 const base=realpathSync(mkdtempSync(join(tmpdir(),'bridge-omp-v2-'))),archive=join(base,'archive'),history=join(base,'history')
 mkdirSync(archive,{mode:0o700});mkdirSync(history,{mode:0o700})
 const grants={owner:['demo'],reader:['demo'],outsider:[]},legacy=new ExportService(archive,grants,{omp:{project:'demo',kind:'omp',root:history}})
 return {base,archive,history,legacy,v2:new ExportV2Service(archive,legacy,grants),grants,close:()=>rmSync(base,{recursive:true,force:true})}
}
test('OMP physical v3 journal exports ordered messages, raw history and missing media fact',async()=>{
 const f=setup();try{
  writeFileSync(join(f.history,'session.jsonl'),journal())
  assert.equal(f.v2.sources('owner','demo').sources[0]?.kind,'omp')
  const result=await f.v2.run('owner','demo','omp')
  assert.equal(result.status.state,'published');assert.equal(result.status.completeness,'partial')
  const listed=await f.v2.query('reader','demo','omp',{type:'list'});assert.equal(listed.items.length,1)
  assert.equal(listed.items[0]?.title,'OMP title')
  const id=listed.items[0]!.id,records=await f.v2.query('reader','demo','omp',{type:'records',conversation:id})
  assert.deepEqual(records.items.map(x=>x.role),['user','pythonExecution','fileMention','compaction'])
  assert.match((await f.v2.query('reader','demo','omp',{type:'text',conversation:id,message:'u1'})).content,/needle/)
  const raw=await f.v2.query('reader','demo','omp',{type:'raw',conversation:id})
  assert.match(Buffer.from(raw.data,'base64').toString(),/model_usage/)
  assert.equal((await f.v2.query('owner','demo','omp',{type:'facts',job:result.status.job,kind:'missing'})).items[0]?.code,'omp_external_artifacts_not_copied')
  await assert.rejects(f.v2.query('outsider','demo','omp',{type:'list'}),/forbidden/)
  assert.equal((await new ExportV2Service(f.archive,f.legacy,f.grants).query('reader','demo','omp',{type:'list'})).items.length,1)
 }finally{f.close()}
})
test('OMP resume binds source bytes and reports malformed v3 files per file',async()=>{
 const f=setup();try{
  writeFileSync(join(f.history,'a.jsonl'),journal());writeFileSync(join(f.history,'b.jsonl'),'{bad}\n')
  const first=await f.v2.run('owner','demo','omp',1);assert.equal(first.nextPosition,1)
  const last=await f.v2.run('owner','demo','omp',1,first.status.job,first.status.resume!);assert.equal(last.status.state,'published')
  assert.equal((await f.v2.query('owner','demo','omp',{type:'facts',job:last.status.job,kind:'failure'})).items[0]?.code,'invalid_omp_source')
  writeFileSync(join(f.history,'b.jsonl'),readFileSync(join(f.history,'b.jsonl'),'utf8')+' ')
  const next=await f.v2.run('owner','demo','omp',1);assert.equal(next.nextPosition,1)
  writeFileSync(join(f.history,'b.jsonl'),'{"changed":true}\n')
  await assert.rejects(f.v2.run('owner','demo','omp',1,next.status.job,next.status.resume!),/fingerprint|source/i)
 }finally{f.close()}
})
test('OMP inventory refuses a symlinked source file',async()=>{
 const f=setup();try{writeFileSync(join(f.base,'outside.jsonl'),journal());symlinkSync(join(f.base,'outside.jsonl'),join(f.history,'inside.jsonl'));await assert.rejects(f.v2.run('owner','demo','omp'),/unsafe|link/i)}finally{f.close()}
})
test('OMP rejects malformed ID, role and title per file while exporting valid history',async()=>{
 const f=setup();try{
  writeFileSync(join(f.history,'a.jsonl'),journal())
  const badId=journal().replace('"id":"u1"','"id":"\\ud800"')
  const badRole=journal().replace('"role":"user"','"role":"\\ud800"')
  const badTitle=journal().replace('"title":"Historical rename"','"title":"bad\\u0000title"')
  for(const [index,body] of [badId,badRole,badTitle].entries())writeFileSync(join(f.history,`bad-${index}.jsonl`),body)
  let page=await f.v2.run('owner','demo','omp',1)
  while(page.nextPosition!==null)page=await f.v2.run('owner','demo','omp',1,page.status.job,page.status.resume!)
  assert.equal(page.status.state,'published')
  assert.equal((await f.v2.query('owner','demo','omp',{type:'list'})).items.length,1)
  assert.equal((await f.v2.query('owner','demo','omp',{type:'facts',job:page.status.job,kind:'failure'})).items.length,3)
 }finally{f.close()}
})
