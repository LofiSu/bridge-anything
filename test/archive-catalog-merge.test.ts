import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ArchiveCatalog,type RecordInput} from '../src/archive/catalog.ts'
import {ArchiveChunkStore} from '../src/archive/chunk-store.ts'
const scope={principal:'owner',project:'project',source:'source'}
async function* frames(...values:RecordInput[]){yield*values}
async function fixture(){const root=realpathSync(mkdtempSync(join(tmpdir(),'catalog-merge-'))),chunks=new ArchiveChunkStore(root,{authorize:()=>true}),catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks});const ref=await chunks.putText(scope,(async function*(){yield 'body'})());return{root,chunks,catalog,ref}}
const begin=(catalog:ArchiveCatalog)=>catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'start',manifest:{history:true,raw:false,attachments:false}})
const conversation=(id='c',title='Chat'):Extract<RecordInput,{type:'conversation'}>=>({type:'conversation',id,title})
const message=(content:string,id='m',c='c'):Extract<RecordInput,{type:'message'}>=>({type:'message',conversation:c,id,role:'user',timestamp:null,content})
const end=(id='c',semantics:'delta'|'snapshot-retain'='snapshot-retain'):RecordInput=>({type:'conversation-end',id,semantics})
const checkpoint=(position='end'):RecordInput=>({type:'checkpoint',position,sourceFingerprint:'fp',inventoryComplete:true})
const publish=(catalog:ArchiveCatalog,job:string)=>catalog.command(scope,{type:'publish',job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
async function resume(catalog:ArchiveCatalog,job:string){const r=await catalog.command(scope,{type:'resume-token',job});return catalog.command(scope,{type:'resume',job,token:r.resume!,sourceFingerprint:'fp',adapterVersion:'v1'})}
async function base(catalog:ArchiveCatalog,content:string){const j=await begin(catalog);await catalog.stage(scope,j.job,frames(conversation(),message(content,'a'),message(content,'b'),end(),conversation('untouched'),message(content,'u','untouched'),end('untouched'),checkpoint()));await publish(catalog,j.job);return j}
test('existing source returns cancellable preparing receipt and copies immutable base before snapshot retention',async()=>{
 const {root,chunks,catalog,ref}=await fixture();await base(catalog,ref.id)
 const old=await catalog.query(scope,{type:'records',conversation:'c'})
 const job=await begin(catalog);assert.equal(job.state,'preparing');assert.equal(job.base,old.revision)
 assert.equal((await catalog.query(scope,{type:'status',job:job.job})).state,'preparing')
 await assert.rejects(catalog.stage(scope,job.job,frames()),{code:'invalid_state'})
 const ready=await resume(catalog,job.job);assert.equal(ready.status.state,'staging');assert.equal(ready.checkpoint?.position,'start');assert.equal(ready.status.counts.messages,3)
 await catalog.stage(scope,job.job,frames(conversation(),message(ref.id,'b'),message(ref.id,'new'),end(),checkpoint()))
 assert.deepEqual((await catalog.query(scope,{type:'records',conversation:'c'})).items.map(m=>m.id),['a','b'])
 await publish(catalog,job.job)
 const reopened=new ArchiveCatalog(root,{authorize:()=>true,chunks}),records=(await reopened.query(scope,{type:'records',conversation:'c'})).items
 assert.deepEqual(records.map(m=>[m.id,m.inLatestSource]),[['b',true],['new',true],['a',false]])
 assert.deepEqual((await reopened.query(scope,{type:'list'})).items.map(c=>[c.id,c.messageCount,c.sourceMessageCount,c.retainedMessageCount]),[['c',3,2,1],['untouched',1,1,0]])
})

test('delta keeps flattened archive order and clears membership; empty snapshots retain all and untouched flags survive copy',async()=>{
 const {catalog,ref}=await fixture();await base(catalog,ref.id)
 let job=await begin(catalog);await resume(catalog,job.job)
 await catalog.stage(scope,job.job,frames(conversation(),message(ref.id,'b'),message(ref.id,'n'),end(),checkpoint()));await publish(catalog,job.job)
 job=await begin(catalog);await resume(catalog,job.job)
 await catalog.stage(scope,job.job,frames(conversation(),message(ref.id,'a'),message(ref.id,'d'),end('c','delta'),checkpoint()));await publish(catalog,job.job)
 assert.deepEqual((await catalog.query(scope,{type:'records',conversation:'c'})).items.map(m=>[m.id,m.inLatestSource]),[['b',undefined],['n',undefined],['a',undefined],['d',undefined]])
 assert.equal((await catalog.query(scope,{type:'list'})).items[0]?.sourceMessageCount,undefined)
 job=await begin(catalog);await resume(catalog,job.job)
 await catalog.stage(scope,job.job,frames(conversation(),end(),checkpoint()));await publish(catalog,job.job)
 assert.deepEqual((await catalog.query(scope,{type:'records',conversation:'c'})).items.map(m=>[m.id,m.inLatestSource]),[['b',false],['n',false],['a',false],['d',false]])
 assert.deepEqual((await catalog.query(scope,{type:'list'})).items.map(c=>[c.id,c.sourceMessageCount,c.retainedMessageCount]),[['c',0,4],['untouched',1,0]])
})

test('unacknowledged old edits, empty snapshots, new rows and facts restore immutable base while acknowledged conversations stay exact',async()=>{
 const {catalog,ref}=await fixture();await base(catalog,ref.id)
 const job=await begin(catalog);await resume(catalog,job.job)
 await catalog.stage(scope,job.job,frames(conversation('untouched','Acknowledged'),message(ref.id,'u','untouched'),end('untouched'),checkpoint('page1')))
 await resume(catalog,job.job)
 await catalog.stage(scope,job.job,frames(conversation('c','Unack'),end(),conversation('new'),message(ref.id,'x','new'),{type:'failure',code:'source_error',record:'x'},{type:'missing',capability:'raw',code:'not_available'}))
 const restored=await resume(catalog,job.job);assert.equal(restored.checkpoint?.position,'page1');assert.deepEqual(restored.status.counts,{conversations:2,messages:3,failures:0,missing:0})
 assert.equal((await catalog.query(scope,{type:'facts',job:job.job,kind:'failure'})).items.length,0)
 await assert.rejects(catalog.stage(scope,job.job,frames(conversation('untouched'))),{code:'duplicate_record'})
 await resume(catalog,job.job)
 await catalog.stage(scope,job.job,frames(conversation(),message(ref.id,'b'),end(),checkpoint('final')));await publish(catalog,job.job)
 assert.deepEqual((await catalog.query(scope,{type:'records',conversation:'c'})).items.map(m=>[m.id,m.inLatestSource]),[['b',true],['a',false]])
 assert.equal((await catalog.query(scope,{type:'list'})).items[1]?.title,'Acknowledged')
})

import type {JsonToken} from '../src/archive/json-stream.ts'
async function* rawTokens(split=false):AsyncGenerator<JsonToken>{yield{kind:'object-start'};yield{kind:'key',value:'value'};yield{kind:'string-start'};if(split){yield{kind:'string-chunk',value:'\ud83d'};yield{kind:'string-chunk',value:'\ude00'}}else yield{kind:'string-chunk',value:'😀'};yield{kind:'string-end'};yield{kind:'object-end'}}
test('attachment inheritance uses token identity across raw chunking; edits and explicit empty arrays clear old files',async()=>{
 const {root,chunks,ref}=await fixture(),catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks,verifyAttachment:()=>true})
 const a=await chunks.putRaw(scope,rawTokens()),b=await chunks.putRaw(scope,rawTokens(true));assert.equal(a.tokenSha256,b.tokenSha256);assert.notEqual(a.sha256,b.sha256)
 const attached={id:'file',fileName:'file.txt',sha256:'0'.repeat(64),size:1}
 const initial=await begin(catalog)
 await catalog.stage(scope,initial.job,frames({...conversation(),raw:a.id},{...message(ref.id,'a'),raw:a.id,attachments:[attached]},{...message(ref.id,'b'),raw:a.id,attachments:[attached]},{...message(ref.id,'c'),raw:a.id,attachments:[attached]},end(),checkpoint()));await publish(catalog,initial.job)
 const job=await begin(catalog);await resume(catalog,job.job)
 await catalog.stage(scope,job.job,frames(conversation(),{...message(ref.id,'a'),raw:b.id},{...message(ref.id,'b'),role:'assistant',raw:b.id},{...message(ref.id,'c'),raw:b.id,attachments:[]},end(),checkpoint()));await publish(catalog,job.job)
 const rows=(await catalog.query(scope,{type:'records',conversation:'c'})).items
 assert.deepEqual(rows.map(m=>m.attachments),[[attached],[],[]]);assert.equal((await catalog.query(scope,{type:'list'})).items[0]?.raw,a.id)
})

import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {unlinkSync} from 'node:fs'
import {fork} from 'node:child_process'
function directory(root:string){const hash=(s:string)=>createHash('sha256').update(s).digest('hex');return join(root,hash(scope.project),hash(scope.source),'v2')}
async function kill(root:string,job:string,mode:string,point:string,content=''){
 const child=fork(new URL('./helpers/archive-catalog-merge-crash.ts',import.meta.url),[root,job,mode,point,content],{stdio:['ignore','ignore','pipe','ipc']});let error='';child.stderr?.on('data',b=>error+=b)
 try{await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('crash timeout '+error)),20000);child.once('message',()=>{clearTimeout(timer);resolve()});child.once('exit',()=>{clearTimeout(timer);reject(Error('crash early exit '+error))});child.once('error',reject)});child.kill('SIGKILL');await new Promise<void>(r=>child.once('exit',()=>r()))}finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')}
 // Only this exact dead synthetic child is recovered by the test operator.
 unlinkSync(join(directory(root),'.catalog-writer'));const db=new DatabaseSync(join(directory(root),'catalog.sqlite'));db.prepare("UPDATE jobs SET lease='' WHERE rev=?").run(JSON.parse(Buffer.from(job,'base64url').toString()).rev);db.close()
}
async function manyBase(catalog:ArchiveCatalog,content:string,n=130){const job=await begin(catalog);async function* data():AsyncGenerator<RecordInput>{yield conversation();for(let i=0;i<n;i++)yield message(content,String(i).padStart(4,'0'));yield end();yield checkpoint()}await catalog.stage(scope,job.job,data());await publish(catalog,job.job)}
test('preparation and base restoration survive every copy/delete/restore crash phase without changing old head',async()=>{
 const {root,catalog,ref}=await fixture();await manyBase(catalog,ref.id)
 const initial=(await catalog.query(scope,{type:'list'})).revision
 for(const point of ['copy-scan','copy-messages','copy-messages-batch']){
  const job=await begin(catalog);await kill(root,job.job,'resume',point)
  const restored=await resume(catalog,job.job);assert.equal(restored.checkpoint?.position,'start');assert.equal(restored.status.counts.messages,130)
  assert.equal((await catalog.query(scope,{type:'list'})).revision,initial)
  await catalog.command(scope,{type:'cancel',job:job.job})
 }
 for(const point of ['scan','messages','restore','restore-batch','facts','complete']){
  const job=await begin(catalog);await resume(catalog,job.job)
  await catalog.stage(scope,job.job,frames(conversation('c','Wrong'),message(ref.id,'new'),end('c','delta'),{type:'failure',code:'source_error',record:'x'}))
  await kill(root,job.job,'resume',point)
  const restored=await resume(catalog,job.job);assert.equal(restored.status.counts.messages,130);assert.equal(restored.checkpoint?.position,'start')
  await catalog.stage(scope,job.job,frames(checkpoint()));await publish(catalog,job.job)
  let count=0,cursor:string|undefined
  do{const page=await catalog.query(scope,{type:'records',conversation:'c',limit:37,...(cursor?{cursor}:{})});for(const m of page.items){assert.equal(m.id,String(count++).padStart(4,'0'));assert.equal(m.inLatestSource,true)}cursor=page.nextCursor??undefined}while(cursor)
  assert.equal(count,130);assert.equal((await catalog.query(scope,{type:'list'})).items[0]?.title,'Chat')
 }
})
test('killed snapshot finalization rolls back old membership and publication stays atomic for an updated source',async()=>{
 const {root,catalog,ref}=await fixture();await manyBase(catalog,ref.id)
 for(const point of ['finalizing','finalizing-batch']){
  const job=await begin(catalog);await resume(catalog,job.job);await kill(root,job.job,'stage',point,ref.id)
  await resume(catalog,job.job);await catalog.stage(scope,job.job,frames(checkpoint()));await publish(catalog,job.job)
  assert.equal((await catalog.query(scope,{type:'list'})).items[0]?.messageCount,130)
 }
 for(const point of ['before','after']){
  const job=await begin(catalog);await resume(catalog,job.job);await catalog.stage(scope,job.job,frames(conversation(),message(ref.id,'new'),end(),checkpoint()))
  await kill(root,job.job,'publish',point)
  const state=await catalog.query(scope,{type:'status',job:job.job})
  if(point==='before'){assert.notEqual(state.state,'published');await resume(catalog,job.job);await publish(catalog,job.job)}else assert.equal(state.state,'published')
  assert.equal((await catalog.query(scope,{type:'records',conversation:'c'})).items[0]?.id,'new')
 }
})

import {recoveryPhases} from '../src/archive/catalog-job-codec.ts'
function onPhase(job:string,phase:string,callback:()=>void){
 const rev=JSON.parse(Buffer.from(job,'base64url').toString()).rev as number,original=DatabaseSync.prototype.exec;let fired=false
 DatabaseSync.prototype.exec=function(sql:string){const result=original.call(this,sql);if(sql==='COMMIT'&&!fired){let matches=false;try{const row=this.prepare('SELECT recovery,lease FROM jobs WHERE rev=?').get(rev),r=row&&JSON.parse(row.recovery as string);matches=!!row?.lease&&Array.isArray(r)&&recoveryPhases[r[1]]===phase}catch{}if(matches){fired=true;callback()}}return result}
 return()=>{DatabaseSync.prototype.exec=original;assert.ok(fired,'phase actually committed: '+phase)}
}
test('independent catalog instance cancellation interrupts copy/finalization/restore and retains resumable private state',async()=>{
 const {root,chunks,catalog,ref}=await fixture();await manyBase(catalog,ref.id)
 const control=new ArchiveCatalog(root,{authorize:()=>true,chunks})
 for(const phase of ['copy-messages','finalizing','restore']){
  const job=await begin(catalog)
  if(phase!=='copy-messages')await resume(catalog,job.job)
  if(phase==='restore')await catalog.stage(scope,job.job,frames(conversation(),message(ref.id,'new')))
  let cancelled:Promise<unknown>|undefined
  const restore=onPhase(job.job,phase,()=>{cancelled=control.command(scope,{type:'cancel',job:job.job})})
  try{const operation=phase==='finalizing'?catalog.stage(scope,job.job,frames(conversation(),message(ref.id,'new'),end())):resume(catalog,job.job);await assert.rejects(operation,{code:'cancelled'});await cancelled}finally{restore()}
  assert.equal((await control.query(scope,{type:'status',job:job.job})).state,'cancelled')
  await assert.rejects(control.query({...scope,principal:'other'},{type:'status',job:job.job}),{code:'job_not_found'})
  const ready=await resume(catalog,job.job);assert.equal(ready.checkpoint?.position,'start');assert.equal(ready.status.counts.messages,130)
  await catalog.stage(scope,job.job,frames(checkpoint()));await publish(catalog,job.job)
 }
})
test('revocation during copying prevents cleanup writes; explicit known operation recovery can retry with current grants',async()=>{
 const {root,chunks,catalog,ref}=await fixture();await manyBase(catalog,ref.id)
 let allowed=true;const guarded=new ArchiveCatalog(root,{authorize:()=>allowed,chunks}),job=await begin(guarded)
 const restore=onPhase(job.job,'copy-messages',()=>{allowed=false})
 try{await assert.rejects(resume(guarded,job.job),{code:'forbidden'})}finally{restore()}
 const state=await catalog.query(scope,{type:'status',job:job.job});assert.equal(state.leaseActive,true)
 await assert.rejects(guarded.command(scope,{type:'resume-token',job:job.job}),{code:'forbidden'})
 // Operation has returned, filesystem lease released. Fixture owner clears only its known SQL lease.
 const db=new DatabaseSync(join(directory(root),'catalog.sqlite'));db.prepare("UPDATE jobs SET lease='' WHERE rev=?").run(JSON.parse(Buffer.from(job.job,'base64url').toString()).rev);db.close();allowed=true
 assert.equal((await resume(guarded,job.job)).status.counts.messages,130)
})
test('two prepared update jobs never silently rebase; old published cursors become stale after winner commit',async()=>{
 const {catalog,ref}=await fixture();await base(catalog,ref.id)
 const page=await catalog.query(scope,{type:'list',limit:1});assert.ok(page.nextCursor)
 const a=await begin(catalog),b=await begin(catalog);await resume(catalog,a.job);await resume(catalog,b.job)
 await catalog.stage(scope,a.job,frames(checkpoint()));await publish(catalog,a.job)
 await assert.rejects(resume(catalog,b.job),{code:'source_conflict'});assert.equal((await catalog.query(scope,{type:'status',job:b.job})).state,'conflict')
 await assert.rejects(catalog.query(scope,{type:'list',limit:1,cursor:page.nextCursor!}),{code:'stale_cursor'})
 assert.equal((await catalog.query(scope,{type:'list'})).revision,JSON.parse(Buffer.from(a.job,'base64url').toString()).rev)
})

test('existing-source copy and restoration preserve escaped4096 IDs with near-limit producer position',async()=>{
 const {root,chunks,ref}=await fixture(),catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks}),id='\x01'.repeat(4096),mid='\x02'.repeat(4096),position='\x04'.repeat(10800)+'😀'
 const first=await begin(catalog);await catalog.stage(scope,first.job,frames(conversation(id),message(ref.id,mid,id),end(id),checkpoint()));await publish(catalog,first.job)
 const job=await catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:position,manifest:{history:true,raw:false,attachments:false}})
 assert.equal((await resume(catalog,job.job)).checkpoint?.position,position)
 await catalog.stage(scope,job.job,frames(conversation(id,'wrong'),message(ref.id,'new',id),end(id,'delta')))
 await catalog.command(scope,{type:'cancel',job:job.job})
 assert.equal((await resume(catalog,job.job)).checkpoint?.position,position)
 await catalog.stage(scope,job.job,frames(checkpoint(position)));await publish(catalog,job.job)
 assert.deepEqual((await catalog.query(scope,{type:'records',conversation:id})).items.map(m=>[m.id,m.inLatestSource]),[[mid,true]])
})

test('valid escaped attachment metadata remains readable and copyable within its normalized row budget',async()=>{
 const {root,chunks,ref}=await fixture(),catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks,verifyAttachment:()=>true})
 const files=Array.from({length:5},(_,i)=>({id:'a'+i,fileName:'"'.repeat(4000),sha256:'0'.repeat(64),size:0}))
 assert.ok(Buffer.byteLength(JSON.stringify(files))<45000)
 const first=await begin(catalog)
 await catalog.stage(scope,first.job,frames(conversation(),{...message(ref.id),attachments:files},end(),checkpoint()));await publish(catalog,first.job)
 const update=await begin(catalog);await resume(catalog,update.job);await catalog.stage(scope,update.job,frames(checkpoint()));await publish(catalog,update.job)
 assert.deepEqual((await catalog.query(scope,{type:'records',conversation:'c'})).items[0]?.attachments,files)
 const retry=await begin(catalog);await resume(catalog,retry.job);await catalog.stage(scope,retry.job,frames(conversation(),{...message(ref.id),attachments:[]},end()))
 await resume(catalog,retry.job);await catalog.stage(scope,retry.job,frames(checkpoint()));await publish(catalog,retry.job)
 assert.deepEqual((await catalog.query(scope,{type:'records',conversation:'c'})).items[0]?.attachments,files)
})

test('actual copy finalization and rollback commits touch at most64 metadata rows including owner/conversation progress',async()=>{
 const {catalog,ref}=await fixture();await manyBase(catalog,ref.id)
 const original=DatabaseSync.prototype.exec,starts=new WeakMap<DatabaseSync,number>();let maximum=0,batches=0
 DatabaseSync.prototype.exec=function(sql:string){
  if(sql==='BEGIN IMMEDIATE')starts.set(this,Number(this.prepare('SELECT total_changes() AS n').get()!.n))
  const result=original.call(this,sql)
  if(sql==='COMMIT'&&starts.has(this)){const rows=Number(this.prepare('SELECT total_changes() AS n').get()!.n)-starts.get(this)!;assert.ok(rows<=64,'actual metadata commit affected '+rows+' rows');maximum=Math.max(maximum,rows);batches++;starts.delete(this)}
  return result
 }
 try{
  const job=await begin(catalog);await resume(catalog,job.job)
  async function* edits():AsyncGenerator<RecordInput>{yield conversation();for(let i=0;i<130;i++)yield message(ref.id,String(i).padStart(4,'0'));yield end();for(let i=0;i<130;i++)yield{type:'failure',code:'source_error',record:'r'+i}}
  await catalog.stage(scope,job.job,edits());await resume(catalog,job.job)
  await catalog.stage(scope,job.job,frames(checkpoint()));await publish(catalog,job.job)
 }finally{DatabaseSync.prototype.exec=original}
 assert.equal(maximum,64);assert.ok(batches>20)
 console.log('CATALOG_COMMIT_ROW_EVIDENCE',JSON.stringify({maximumAffectedRows:maximum,observedCommits:batches}))
})

test('budget-failed preparation retries with larger budget without acknowledging failure facts or corrupting repeated resume',async()=>{
 for(const completeness of ['complete','partial'] as const){
  const {root,chunks,catalog,ref}=await fixture();await base(catalog,ref.id)
  const low=new ArchiveCatalog(root,{authorize:()=>true,chunks,maxJobRecords:1}),job=await begin(low)
  for(let i=0;i<3;i++)await assert.rejects(resume(low,job.job),{code:'budget_exceeded'})
  const ready=await resume(catalog,job.job);assert.deepEqual(ready.status.counts,{conversations:2,messages:3,failures:0,missing:0});assert.equal(ready.checkpoint?.position,'start')
  assert.deepEqual((await catalog.query(scope,{type:'facts',job:job.job,kind:'failure'})).items,[])
  assert.deepEqual((await resume(catalog,job.job)).status.counts,ready.status.counts)
  await catalog.stage(scope,job.job,frames(checkpoint()))
  await catalog.command(scope,{type:'publish',job:job.job,completeness,sourceFingerprint:'fp',inventoryComplete:true})
  assert.equal((await catalog.query(scope,{type:'list'})).items.length,2)
 }
})

function priorPreparationFacts(root:string,job:string,n=130,acknowledged=false){
 const db=new DatabaseSync(join(directory(root),'catalog.sqlite')),rev=JSON.parse(Buffer.from(job,'base64url').toString()).rev
 try{const row=db.prepare('SELECT counts FROM jobs WHERE rev=?').get(rev)!,counts=JSON.parse(row.counts as string);counts[3]=n
 db.exec('BEGIN IMMEDIATE');for(let seq=1;seq<=n;seq++)db.prepare('INSERT INTO facts VALUES (?,?,?,?,?)').run(rev,'failure',seq,JSON.stringify({code:'catalog_budget_exceeded',record:'input'}),acknowledged?0:1)
 db.prepare('UPDATE jobs SET counts=? WHERE rev=?').run(JSON.stringify(counts),rev);db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE)')}finally{db.close()}
}
test('prior unacknowledged preparation facts reconcile in bounded batches across kill and cancel before baseline commit',async()=>{
 for(const interruption of ['kill','cancel'] as const){
  const {root,chunks,catalog,ref}=await fixture();await base(catalog,ref.id)
  const low=new ArchiveCatalog(root,{authorize:()=>true,chunks,maxJobRecords:1}),job=await begin(low);await assert.rejects(resume(low,job.job),{code:'budget_exceeded'})
  priorPreparationFacts(root,job.job)
  const retryCatalog=new ArchiveCatalog(root,{authorize:()=>true,chunks,maxJobRecords:5})
  if(interruption==='kill')await kill(root,job.job,'resume','copy-facts-batch')
  else{let cancelled:Promise<unknown>|undefined;const restore=onPhase(job.job,'copy-facts',()=>{cancelled=catalog.command(scope,{type:'cancel',job:job.job})});try{await assert.rejects(resume(catalog,job.job),{code:'cancelled'});await cancelled}finally{restore()}}
  const ready=await resume(retryCatalog,job.job);assert.equal(ready.checkpoint?.position,'start');assert.deepEqual(ready.status.counts,{conversations:2,messages:3,failures:0,missing:0})
  assert.equal((await catalog.query(scope,{type:'facts',job:job.job,kind:'failure'})).items.length,0)
  assert.deepEqual((await resume(catalog,job.job)).status.counts,ready.status.counts)
  await catalog.stage(scope,job.job,frames(checkpoint()));await publish(catalog,job.job)
 }
})
test('preparation refuses impossible acknowledged facts rather than silently deleting them',async()=>{
 const {root,chunks,catalog,ref}=await fixture();await base(catalog,ref.id)
 const low=new ArchiveCatalog(root,{authorize:()=>true,chunks,maxJobRecords:1}),job=await begin(low);await assert.rejects(resume(low,job.job),{code:'budget_exceeded'})
 priorPreparationFacts(root,job.job,1,true)
 await assert.rejects(resume(catalog,job.job),{code:'unsafe_store'})
 assert.equal((await catalog.query(scope,{type:'facts',job:job.job,kind:'failure'})).items.length,1)
})

test('old preparation diagnostics do not consume the raised source metadata budget before reconciliation',async()=>{
 const {root,chunks,catalog,ref}=await fixture();await base(catalog,ref.id)
 const low=new ArchiveCatalog(root,{authorize:()=>true,chunks,maxJobRecords:1}),job=await begin(low);await assert.rejects(resume(low,job.job),{code:'budget_exceeded'})
 priorPreparationFacts(root,job.job)
 const exact=new ArchiveCatalog(root,{authorize:()=>true,chunks,maxJobRecords:5})
 assert.deepEqual((await resume(exact,job.job)).status.counts,{conversations:2,messages:3,failures:0,missing:0})
})
