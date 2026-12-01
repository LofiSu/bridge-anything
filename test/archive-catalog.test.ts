import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ArchiveChunkStore } from '../src/archive/chunk-store.ts'
import { ArchiveCatalog, type RecordInput } from '../src/archive/catalog.ts'
const scope = { principal: 'owner', project: 'project', source: 'source' }
function root() { return realpathSync(mkdtempSync(join(tmpdir(),'catalog-'))) }
async function* frames(...records: RecordInput[]) { yield* records }
async function fixture() {
 const path=root(), chunks=new ArchiveChunkStore(path,{authorize:()=>true})
 const ref=await chunks.putText(scope,(async function*(){yield 'hello'})())
 return {path,chunks,ref,catalog:new ArchiveCatalog(path,{authorize:()=>true,chunks})}
}
test('initial catalog publishes real sealed refs and reopens shared history with private jobs',async()=>{
 const {path,chunks,ref,catalog}=await fixture()
 const job=await catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'start',manifest:{history:true,raw:false,attachments:false}})
 const receipt=await catalog.stage(scope,job.job,frames({type:'conversation',id:'c',title:'Chat'},{type:'message',conversation:'c',id:'m',role:'user',timestamp:null,content:ref.id},{type:'conversation-end',id:'c',semantics:'snapshot-retain'},{type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}))
 assert.equal(receipt.state,'paused')
 assert.deepEqual((await catalog.query(scope,{type:'list'})).items,[])
 const published=await catalog.command(scope,{type:'publish',job:job.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
 assert.equal(published.state,'published')
 const reopened=new ArchiveCatalog(path,{authorize:()=>true,chunks})
 assert.equal((await reopened.query({...scope,principal:'reader'},{type:'list'})).items[0]?.messageCount,1)
 const records=await reopened.query(scope,{type:'records',conversation:'c'})
 assert.equal(records.items[0]?.content,ref.id);assert.equal(records.items[0]?.inLatestSource,true)
 await assert.rejects(reopened.query({...scope,principal:'reader'},{type:'status',job:job.job}),{code:'job_not_found'})
})

const begin=(catalog:ArchiveCatalog,s=scope)=>catalog.command(s,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'start',manifest:{history:true,raw:false,attachments:false}})
const checkpoint=(position='end'):RecordInput=>({type:'checkpoint',position,sourceFingerprint:'fp',inventoryComplete:true})
const conversation=(id='c'):RecordInput=>({type:'conversation',id,title:'Chat'})
const end=(id='c'):RecordInput=>({type:'conversation-end',id,semantics:'snapshot-retain'})
const message=(content:string,conversation='c',id='m'):RecordInput=>({type:'message',conversation,id,role:'user',timestamp:null,content})
const publish=(catalog:ArchiveCatalog,job:string,completeness:'complete'|'partial'='complete')=>catalog.command(scope,{type:'publish',job,completeness,sourceFingerprint:'fp',inventoryComplete:true})
async function resume(catalog:ArchiveCatalog,job:string,s=scope){const reissued=await catalog.command(s,{type:'resume-token',job});return await catalog.command(s,{type:'resume',job,token:reissued.resume!,sourceFingerprint:'fp',adapterVersion:'v1'})}

test('EOF never acknowledges; owner receipt loss recovers exact prior position and rolls back unacknowledged rows/facts',async()=>{
 const {catalog,ref}=await fixture(),job=await begin(catalog)
 const first=await catalog.stage(scope,job.job,frames(conversation('ack'),message(ref.id,'ack'),end('ack'),checkpoint('page-1')))
 assert.equal(first.checkpoint,1)
 await resume(catalog,job.job)
 await catalog.stage(scope,job.job,frames(conversation('unack'),message(ref.id,'unack'),end('unack'),{type:'failure',code:'source_error',record:'record-id'},{type:'missing',capability:'raw',code:'not_available'}))
 assert.equal((await catalog.query(scope,{type:'status',job:job.job})).counts.messages,2)
 const restored=await resume(catalog,job.job)
 assert.equal(restored.checkpoint?.position,'page-1');assert.equal(restored.status.counts.messages,1)
 assert.equal((await catalog.query(scope,{type:'facts',job:job.job,kind:'failure'})).items.length,0)
 const status=await catalog.query(scope,{type:'status',job:job.job});assert.ok(!('resume' in status));assert.ok(!JSON.stringify(status).includes('page-1'))
 await catalog.stage(scope,job.job,frames(conversation('unack'),message(ref.id,'unack'),end('unack'),checkpoint('page-2')))
 await publish(catalog,job.job)
 assert.equal((await catalog.query(scope,{type:'list'})).items.length,2)
 assert.equal((await catalog.query(scope,{type:'records',conversation:'unack'})).items.length,1)
})

test('true duplicates fail visibly, remain retryable and cannot reopen acknowledged conversations',async()=>{
 const {catalog,ref}=await fixture(),job=await begin(catalog)
 await assert.rejects(catalog.stage(scope,job.job,frames(conversation(),message(ref.id),message(ref.id))),{code:'duplicate_record'})
 assert.equal((await catalog.query(scope,{type:'status',job:job.job})).state,'failed')
 assert.equal((await resume(catalog,job.job)).checkpoint?.position,'start')
 await catalog.stage(scope,job.job,frames(conversation(),message(ref.id),end(),checkpoint()))
 await resume(catalog,job.job)
 await assert.rejects(catalog.stage(scope,job.job,frames(conversation())),{code:'duplicate_record'})
 await resume(catalog,job.job)
 await publish(catalog,job.job)
})

test('cancel interrupts an indefinitely unresolved next and return, preserves checkpoints, releases lease and invalidates old token',async()=>{
 const {path,chunks,catalog,ref}=await fixture(),job=await begin(catalog)
 let pulled!:()=>void;const ready=new Promise<void>(r=>pulled=r);let returns=0,nextCalls=0
 const producer:AsyncIterable<RecordInput>={[Symbol.asyncIterator](){return {next(){nextCalls++;pulled();return new Promise<IteratorResult<RecordInput>>(()=>{})},return(){returns++;return new Promise<IteratorResult<RecordInput>>(()=>{})}}}}
 const running=catalog.stage(scope,job.job,producer)
 const rejected=assert.rejects(running,{code:'cancelled'})
 await ready
 const other=new ArchiveCatalog(path,{authorize:()=>true,chunks})
 assert.equal((await other.command(scope,{type:'cancel',job:job.job})).state,'cancelling')
 await rejected
 assert.equal(nextCalls,1);assert.equal(returns,1)
 assert.equal((await catalog.query(scope,{type:'status',job:job.job})).state,'cancelled')
 assert.equal((await catalog.command(scope,{type:'cancel',job:job.job})).state,'cancelled')
 await assert.rejects(catalog.command(scope,{type:'resume',job:job.job,token:job.resume!,sourceFingerprint:'fp',adapterVersion:'v1'}),{code:'invalid_token'})
 const retried=await resume(catalog,job.job);assert.equal(retried.checkpoint?.position,'start')
 await catalog.stage(scope,job.job,frames(conversation(),message(ref.id),end(),checkpoint()))
 await publish(catalog,job.job)
 await assert.rejects(catalog.command(scope,{type:'cancel',job:job.job}),{code:'invalid_state'})
})

test('AbortSignal pauses unresolved producers; revoked grants cannot perform cleanup writes',async()=>{
 for(const mode of ['abort','revoke']){
  const p=root();let allowed=true,pulled!:()=>void;const ready=new Promise<void>(r=>pulled=r),controller=new AbortController()
  const chunks=new ArchiveChunkStore(p,{authorize:()=>allowed}),catalog=new ArchiveCatalog(p,{authorize:()=>allowed,chunks}),job=await begin(catalog)
  const running=catalog.stage(scope,job.job,{[Symbol.asyncIterator](){return {next(){pulled();return new Promise<IteratorResult<RecordInput>>(()=>{})}}}},{signal:controller.signal})
  const rejected=assert.rejects(running,{code:mode==='abort'?'cancelled':'forbidden'});await ready
  if(mode==='abort')controller.abort('SECRET');else allowed=false
  await rejected;allowed=true
  const state=await catalog.query(scope,{type:'status',job:job.job})
  if(mode==='abort'){assert.equal(state.state,'paused');assert.equal(state.leaseActive,false);await resume(catalog,job.job)}
  else{assert.equal(state.state,'staging');assert.equal(state.leaseActive,true)}
 }
})

test('sealed source/kind checks reject wrong-source, raw-as-text and unfinished blobs without content loads',async()=>{
 const {path,chunks,catalog,ref}=await fixture()
 const raw=await chunks.putRaw(scope,(async function*(){yield {kind:'literal',value:null} as const})())
 const alien=await chunks.putText({...scope,source:'alien'},(async function*(){yield 'alien'})())
 for(const id of [raw.id,alien.id,'00000000-0000-4000-8000-000000000000']){
  const job=await begin(catalog)
  await assert.rejects(catalog.stage(scope,job.job,frames(conversation(),message(id))),{code:'invalid_reference'})
 }
 const unsealed=await chunks.putText(scope,(async function*(){yield 'staged'})())
 const db=new DatabaseSync(join(location(path),'chunks.sqlite'));db.prepare("UPDATE blobs SET status='staging' WHERE id=?").run(unsealed.id);db.close()
 const job=await begin(catalog);await assert.rejects(catalog.stage(scope,job.job,frames(conversation(),message(unsealed.id))),{code:'invalid_reference'})
 assert.equal(chunks.stat(scope,ref.id).kind,'text')
})

import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync, writeFileSync, chmodSync, unlinkSync, symlinkSync, linkSync } from 'node:fs'
function location(p:string,s=scope){return join(p,createHash('sha256').update(s.project).digest('hex'),createHash('sha256').update(s.source).digest('hex'),'v2')}

test('metadata supports max IDs, source order, byte-bounded signed keysets and rejects forged stored oversized rows',async()=>{
 const {catalog,ref,path}=await fixture(),job=await begin(catalog),id='\u0001'.repeat(4096),second='😀'.repeat(2048)
 await catalog.stage(scope,job.job,frames(conversation(id),message(ref.id,id,second),message(ref.id,id,id),end(id),conversation('z'),end('z'),checkpoint()))
 await publish(catalog,job.job)
 const page=await catalog.query(scope,{type:'records',conversation:id,limit:1})
 assert.equal(page.items[0]?.id,second);assert.ok(page.nextCursor);assert.ok(Buffer.byteLength(page.nextCursor!)<=65536)
 const next=await catalog.query(scope,{type:'records',conversation:id,limit:1,cursor:page.nextCursor!})
 assert.equal(next.items[0]?.id,id);assert.equal(next.nextCursor,null)
 for(const request of [{limit:2},{maxBytes:262144},{conversation:'z'}])await assert.rejects(catalog.query(scope,{type:'records',conversation:id,limit:1,cursor:page.nextCursor!,...request}),{code:'invalid_cursor'})
 await assert.rejects(catalog.query({...scope,principal:'other'},{type:'records',conversation:id,limit:1,cursor:page.nextCursor!}),{code:'invalid_cursor'})
 await assert.rejects(catalog.query(scope,{type:'records',conversation:id,cursor:page.nextCursor!.slice(0,-1)+'x',limit:1}),{code:'invalid_cursor'})
 await assert.rejects(catalog.query(scope,{type:'records',conversation:id,maxBytes:100}),{code:'budget_exceeded'})
 const list=await catalog.query(scope,{type:'list',limit:1});assert.ok(list.nextCursor)
 const db=new DatabaseSync(join(location(path),'catalog.sqlite'));db.prepare('UPDATE conversations SET title=? WHERE id=?').run('x'.repeat(1000000),id);db.close()
 await assert.rejects(catalog.query(scope,{type:'list'}),{code:'unsafe_store'})
})

test('publication requires acknowledged final checkpoint, explicit inventory and closed conversations; partial facts are private/paged',async()=>{
 const {catalog,ref}=await fixture(),job=await begin(catalog)
 await catalog.stage(scope,job.job,frames(conversation(),message(ref.id)))
 await assert.rejects(publish(catalog,job.job,'partial'),{code:'invalid_state'})
 await resume(catalog,job.job)
 await catalog.stage(scope,job.job,frames(conversation(),message(ref.id),end(),{type:'failure',code:'source_error',record:'native-record'},{type:'missing',capability:'raw',code:'unsupported'},checkpoint()))
 await assert.rejects(publish(catalog,job.job),{code:'invalid_state'})
 // A refused publication leaves a retryable failed job; resume restores its ack.
 await resume(catalog,job.job)
 const failed=await catalog.query(scope,{type:'facts',job:job.job,kind:'failure'});assert.deepEqual(failed.items,[{code:'source_error',record:'native-record'}])
 await assert.rejects(catalog.query({...scope,principal:'other'},{type:'facts',job:job.job,kind:'missing'}),{code:'job_not_found'})
 await publish(catalog,job.job,'partial')
 const next=await begin(catalog).then(()=>null,e=>e);assert.equal(next.code,'unsupported_update')
})

import { fork, spawnSync } from 'node:child_process'
async function crash(path:string,job:string,mode:string,point:string,content=''){
 const child=fork(new URL('./helpers/archive-catalog-crash.ts',import.meta.url),[path,job,mode,point,content],{stdio:['ignore','ignore','pipe','ipc']})
 let stderr='';child.stderr?.on('data',d=>stderr+=d)
 try{
  await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('crash timeout '+stderr)),20000);child.once('message',()=>{clearTimeout(timer);resolve()});child.once('error',e=>{clearTimeout(timer);reject(e)});child.once('exit',()=>{clearTimeout(timer);reject(Error('early crash exit '+stderr))})})
  child.kill('SIGKILL');await new Promise<void>(resolve=>child.once('exit',()=>resolve()))
 }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')}
}
function recoverSyntheticLease(path:string){
 // Test/operator step only: child is known dead and its exact synthetic directory
 // belongs to this fixture. Production never steals stale SQL/filesystem leases.
 const dir=location(path);unlinkSync(join(dir,'.catalog-writer'))
 const db=new DatabaseSync(join(dir,'catalog.sqlite'));db.exec("UPDATE jobs SET lease=''");db.close()
}
test('SIGKILL before/after record/checkpoint commits retains actual adapter cursor, no replay duplicates',async()=>{
 for(const point of ['conversation','message','end','fact','checkpoint']){
  const {catalog,path,ref}=await fixture(),job=await begin(catalog)
  await crash(path,job.job,'stage',point,ref.id)
  await assert.rejects(resume(catalog,job.job),{code:'write_conflict'})
  recoverSyntheticLease(path)
  const restored=await resume(catalog,job.job)
  assert.equal(restored.checkpoint?.position,point==='checkpoint'?'after':'start',point)
  assert.equal(restored.status.counts.messages,point==='checkpoint'?1:0,point)
  if(point!=='checkpoint')await catalog.stage(scope,job.job,frames(conversation(),message(ref.id),end(),checkpoint()))
  await publish(catalog,job.job,point==='checkpoint'?'partial':'complete')
  assert.equal((await catalog.query(scope,{type:'records',conversation:'c'})).items.length,1)
 }
})
test('SIGKILL in every initial-source rollback phase is idempotent after explicit known lease recovery',async()=>{
 for(const point of ['scan','messages','delete-batch','facts','facts-last','complete']){
  const {catalog,path,ref}=await fixture(),job=await begin(catalog)
  async function* data():AsyncGenerator<RecordInput>{yield conversation();for(let i=0;i<130;i++)yield message(ref.id,'c','m'+String(i).padStart(3,'0'));yield end();yield {type:'failure',code:'source_error',record:'record'};yield {type:'missing',capability:'raw',code:'not_available'}}
  await catalog.stage(scope,job.job,data())
  await crash(path,job.job,'resume',point)
  recoverSyntheticLease(path)
  const restored=await resume(catalog,job.job)
  assert.deepEqual(restored.status.counts,{conversations:0,messages:0,failures:0,missing:0},point)
  assert.equal(restored.checkpoint?.position,'start')
  await catalog.stage(scope,job.job,frames(conversation(),message(ref.id),end(),checkpoint()))
  await publish(catalog,job.job)
  assert.equal((await catalog.query(scope,{type:'records',conversation:'c'})).items.length,1)
 }
})
test('head/job publication commit is atomic across SIGKILL and committed cold WAL reopens safely',async()=>{
 for(const point of ['before','after']){
  const {catalog,path,ref}=await fixture(),job=await begin(catalog)
  await catalog.stage(scope,job.job,frames(conversation(),message(ref.id),end(),checkpoint()))
  await crash(path,job.job,'publish',point)
  const list=await catalog.query(scope,{type:'list'}),state=await catalog.query(scope,{type:'status',job:job.job})
  assert.equal(list.items.length,point==='after'?1:0);assert.equal(state.state,point==='after'?'published':'staging')
  if(point==='before'){recoverSyntheticLease(path);await resume(catalog,job.job);await publish(catalog,job.job)}
 }
})

import { CatalogStorage, catalogSchema } from '../src/archive/catalog-storage.ts'
test('exact Node22 DDL max escaped identity fits fixed approval window and remains identical after metadata growth',async()=>{
 const path=root(),s={principal:'owner',project:'\u0001'.repeat(4096),source:'\u0002'.repeat(4096)},chunks=new ArchiveChunkStore(path,{authorize:()=>true}),catalog=new ArchiveCatalog(path,{authorize:()=>true,chunks})
 const job=await begin(catalog,s),dbpath=join(location(path,s),'catalog.sqlite')
 const db=new DatabaseSync(dbpath)
 assert.deepEqual(db.prepare('SELECT name,rootpage FROM sqlite_schema').all().map(r=>[r.name,r.rootpage]),[['identity',2],['head',3],['jobs',4],['conversations',5],['sqlite_autoindex_conversations_1',6],['messages',7],['sqlite_autoindex_messages_1',8],['facts',9],['sqlite_autoindex_facts_1',10],['message_order',11]])
 assert.equal(db.prepare('PRAGMA page_count').get()!.page_count,23)
 for(const [pragma,expected] of [['page_size',4096],['user_version',2],['auto_vacuum',0]] as const)assert.equal(db.prepare('PRAGMA '+pragma).get()![pragma],expected)
 assert.deepEqual(db.prepare('SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL').all().map(r=>r.sql),[...catalogSchema])
 db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close()
 let bytes=readFileSync(dbpath);assert.equal(bytes[100],13);assert.equal(bytes.readUInt16BE(103),10);assert.equal(bytes[4096],13);assert.equal(bytes.readUInt16BE(4099),1);assert.equal(bytes[20],0)
 async function* data():AsyncGenerator<RecordInput>{for(let i=0;i<150;i++){yield {type:'conversation',id:'c'+i,title:'t'.repeat(4096)};yield {type:'conversation-end',id:'c'+i}}yield checkpoint()}
 await catalog.stage(s,job.job,data())
 const published=await catalog.command(s,{type:'publish',job:job.job,sourceFingerprint:'fp',inventoryComplete:true,completeness:'complete'});assert.equal(published.counts.conversations,150)
 const reopen=new ArchiveCatalog(path,{authorize:()=>true,chunks});const page=await reopen.query(s,{type:'list',limit:100});assert.ok(page.items.length>0&&page.items.length<100);assert.ok(Buffer.byteLength(JSON.stringify(page))<=131072)
 let total=page.items.length,cursor=page.nextCursor;while(cursor){const more=await reopen.query(s,{type:'list',limit:100,cursor});total+=more.items.length;cursor=more.nextCursor}assert.equal(total,150)
 const grown=new DatabaseSync(dbpath);assert.ok((grown.prepare('PRAGMA page_count').get()!.page_count as number)>32);grown.exec('PRAGMA wal_checkpoint(TRUNCATE)');grown.close()
 bytes=readFileSync(dbpath);assert.equal(bytes.readUInt16BE(103),10);assert.equal(bytes.readUInt16BE(4099),1)
 console.log('CATALOG_LAYOUT_EVIDENCE',JSON.stringify({node:process.version,initialPages:23,schemaCells:10,identityRoot:2,identityCells:1,grownPages:bytes.length/4096}))
})
function snapshot(dir:string){return readdirSync(dir).sort().map(name=>[name,readFileSync(join(dir,name))] as const)}
test('unknown schema/version/roots/malformed leaf and oversized payload reject without touching source DB or sidecars',async()=>{
 for(const mutation of ['version','table','root','interior','payload']){
  const {catalog,path}=await fixture(),job=await begin(catalog),dir=location(path),dbpath=join(dir,'catalog.sqlite')
  const db=new DatabaseSync(dbpath)
  if(mutation==='version')db.exec('PRAGMA user_version=99')
  if(mutation==='table')db.exec('CREATE TABLE unknown(x TEXT)')
  if(mutation==='root')db.exec("PRAGMA writable_schema=ON; UPDATE sqlite_schema SET rootpage=12 WHERE name='head'; PRAGMA writable_schema=OFF")
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close()
  if(mutation==='interior'||mutation==='payload'){
   const bytes=readFileSync(dbpath)
   if(mutation==='interior')bytes[100]=5
   else{const cell=bytes.readUInt16BE(108);bytes[cell]=0xff;bytes[cell+1]=0xff;bytes[cell+2]=0x7f}
   writeFileSync(dbpath,bytes,{mode:0o600})
  }
  const before=snapshot(dir)
  await assert.rejects(catalog.query(scope,{type:'status',job:job.job}),{code:'unsafe_store'},mutation)
  await assert.rejects(begin(catalog),{code:'unsafe_store'},mutation)
  assert.deepEqual(snapshot(dir),before,mutation)
 }
})
test('cold-WAL invalid checksums and partial tail reject byte-identically before source SQLite opens',async()=>{
 for(const kind of ['checksum','partial']){
  const {catalog,path,ref}=await fixture(),job=await begin(catalog),dir=location(path)
  await crash(path,job.job,'stage','message',ref.id)
  const walpath=join(dir,'catalog.sqlite-wal'),bytes=readFileSync(walpath)
  if(kind==='checksum'){bytes[bytes.length-1]=bytes[bytes.length-1]!^1;writeFileSync(walpath,bytes)}
  else writeFileSync(walpath,Buffer.concat([bytes,Buffer.from([1])]))
  const before=snapshot(dir)
  await assert.rejects(catalog.query(scope,{type:'status',job:job.job}),{code:'unsafe_store'})
  assert.deepEqual(snapshot(dir),before)
 }
})
test('private catalog file/directory/sidecar and stale lease policies never repair or steal artifacts',async()=>{
 for(const suffix of ['','-wal','-shm','-journal','.catalog-writer'])for(const kind of ['mode','symlink','hardlink']){
  const {catalog,path}=await fixture(),job=await begin(catalog),dir=location(path),file=suffix==='.catalog-writer'?join(dir,suffix):join(dir,'catalog.sqlite'+suffix),target=join(path,'target')
  writeFileSync(target,'untouched',{mode:0o600});try{unlinkSync(file)}catch{}
  if(kind==='mode')writeFileSync(file,'unsafe',{mode:0o644})
  else if(kind==='symlink')symlinkSync(target,file)
  else linkSync(target,file)
  await assert.rejects(catalog.query(scope,{type:'status',job:job.job}),{code:'unsafe_store'})
  assert.equal(readFileSync(target,'utf8'),'untouched')
 }
 const {catalog,path}=await fixture(),job=await begin(catalog),lock=join(location(path),'.catalog-writer')
 writeFileSync(lock,'known only to external operator',{mode:0o600})
 await assert.rejects(catalog.stage(scope,job.job,frames()),{code:'write_conflict'})
 assert.equal(readFileSync(lock,'utf8'),'known only to external operator')
 chmodSync(location(path),0o755);await assert.rejects(catalog.query(scope,{type:'status',job:job.job}),{code:'unsafe_store'})
})
test('trusted attachment verifier receives only immutable descriptors; absent verifier and oversized rows fail visibly',async()=>{
 const {path,chunks,ref}=await fixture(),attachment={id:'asset',fileName:'image.png',sha256:'a'.repeat(64),size:12}
 const unavailable=new ArchiveCatalog(path,{authorize:()=>true,chunks}),job=await begin(unavailable)
 await assert.rejects(unavailable.stage(scope,job.job,frames(conversation(),{...message(ref.id),type:'message',conversation:'c',id:'m',role:'user',timestamp:null,content:ref.id,attachments:[attachment]})),{code:'invalid_reference'})
 const catalog=new ArchiveCatalog(path,{authorize:()=>true,chunks,verifyAttachment:(s,a)=>{assert.equal(s.source,scope.source);assert.equal(Object.isFrozen(a),true);assert.deepEqual(a,attachment);return true}})
 const accepted=await begin(catalog)
 await catalog.stage(scope,accepted.job,frames(conversation(),{type:'message',conversation:'c',id:'m',role:'user',timestamp:null,content:ref.id,attachments:[attachment]},end(),checkpoint()))
 await publish(catalog,accepted.job)
 assert.deepEqual((await catalog.query(scope,{type:'records',conversation:'c'})).items[0]?.attachments,[attachment])
 const other={...scope,source:'budget'};const budgeted=await begin(catalog,other)
 await assert.rejects(catalog.stage(other,budgeted.job,frames({type:'conversation',id:'\u0001'.repeat(4096),title:'\u0002'.repeat(4096),raw:'x'.repeat(20000)})),{code:'budget_exceeded'})
})

test('requested raw completeness requires originating refs or explicit partial capability/failure accounting',async()=>{
 for(const accounting of ['none','missing','failure','refs']){
  const {catalog,chunks,ref}=await fixture(),job=await catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'start',manifest:{history:true,raw:true,attachments:false}})
  const raw=await chunks.putRaw(scope,(async function*(){yield {kind:'literal',value:null} as const})())
  const data:RecordInput[]=[{type:'conversation',id:'c',title:'Chat',...(accounting==='refs'?{raw:raw.id}:{})},{type:'message',conversation:'c',id:'m',role:'user',timestamp:null,content:ref.id,...(accounting==='refs'?{raw:raw.id}:{})},end()]
  if(accounting==='missing')data.push({type:'missing',capability:'raw',code:'not_available'})
  if(accounting==='failure')data.push({type:'failure',code:'raw_read_failed',record:'native-id'})
  data.push(checkpoint());await catalog.stage(scope,job.job,frames(...data))
  if(accounting==='none'){await assert.rejects(publish(catalog,job.job),{code:'invalid_state'});await resume(catalog,job.job);await assert.rejects(publish(catalog,job.job,'partial'),{code:'invalid_state'})}
  else await publish(catalog,job.job,accounting==='refs'?'complete':'partial')
 }
})

test('cancellation during bounded finalization/recovery prevents publication and retries exact acknowledged state',async()=>{
 for(const operation of ['finalize','recover']){
  const {catalog,path,chunks,ref}=await fixture(),job=await begin(catalog),other=new ArchiveCatalog(path,{authorize:()=>true,chunks})
  let cancellation:Promise<unknown>|undefined
  async function* data():AsyncGenerator<RecordInput>{
   yield conversation();for(let i=0;i<130;i++)yield message(ref.id,'c','m'+i)
   if(operation==='finalize')setImmediate(()=>{cancellation=other.command(scope,{type:'cancel',job:job.job})})
   yield end()
  }
  if(operation==='finalize')await assert.rejects(catalog.stage(scope,job.job,data()),{code:'cancelled'})
  else{await catalog.stage(scope,job.job,data());setImmediate(()=>{cancellation=other.command(scope,{type:'cancel',job:job.job})});await assert.rejects(resume(catalog,job.job),{code:'cancelled'})}
  await cancellation
  assert.equal((await catalog.query(scope,{type:'status',job:job.job})).state,'cancelled')
  const restored=await resume(catalog,job.job);assert.equal(restored.checkpoint?.position,'start');assert.equal(restored.status.counts.messages,0)
  await catalog.stage(scope,job.job,frames(conversation(),message(ref.id),end(),checkpoint()))
  await publish(catalog,job.job)
 }
})
test('cancel wins checkpoint/failure cleanup CAS and publish race; committed publication makes cancellation refuse',async()=>{
 for(const mode of ['checkpoint','failure','publish']){
  const {path,chunks,catalog,ref}=await fixture(),job=await begin(catalog),other=new ArchiveCatalog(path,{authorize:()=>true,chunks})
  if(mode==='publish'){
   await catalog.stage(scope,job.job,frames(conversation(),message(ref.id),end(),checkpoint()))
   const publishing=publish(catalog,job.job),rejected=assert.rejects(publishing,{code:'cancelled'})
   await other.command(scope,{type:'cancel',job:job.job});await rejected
  }else{
   const producer:AsyncIterable<RecordInput>={[Symbol.asyncIterator](){return {async next(){await other.command(scope,{type:'cancel',job:job.job});if(mode==='failure')throw Error('SECRET_UPSTREAM');return {done:false,value:checkpoint()}},async return(){return {done:true,value:undefined}}}}}
   await assert.rejects(catalog.stage(scope,job.job,producer),{code:'cancelled'})
  }
  const state=await catalog.query(scope,{type:'status',job:job.job});assert.equal(state.state,'cancelled');assert.equal(state.checkpoint,mode==='publish'?1:0)
  assert.equal((await catalog.query(scope,{type:'list'})).items.length,0)
  await resume(catalog,job.job)
  if(mode!=='publish')await catalog.stage(scope,job.job,frames(checkpoint()))
  await publish(catalog,job.job)
  await assert.rejects(other.command(scope,{type:'cancel',job:job.job}),{code:'invalid_state'})
 }
})

test('independent process cancel is observed while producer next remains pending without shared notification',async()=>{
 const {catalog,path}=await fixture(),job=await begin(catalog)
 let pulled!:()=>void;const ready=new Promise<void>(r=>pulled=r)
 const running=catalog.stage(scope,job.job,{[Symbol.asyncIterator](){return {next(){pulled();return new Promise<IteratorResult<RecordInput>>(()=>{})}}}})
 const rejected=assert.rejects(running,{code:'cancelled'});await ready
 const child=spawnSync(process.execPath,[new URL('./helpers/archive-catalog-crash.ts',import.meta.url).pathname,path,job.job,'cancel',''],{encoding:'utf8',timeout:10000})
 assert.equal(child.status,0,child.stderr);assert.equal(JSON.parse(child.stdout).state,'cancelling')
 await rejected
 const state=await catalog.query(scope,{type:'status',job:job.job});assert.equal(state.state,'cancelled');assert.equal(state.leaseActive,false)
 await resume(catalog,job.job)
})

import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
test('namespace fsync failure precedes head visibility and successful publication has no propagating postcommit directory work',async()=>{
 const {catalog,path,ref}=await fixture(),job=await begin(catalog)
 await catalog.stage(scope,job.job,frames(conversation(),message(ref.id),end(),checkpoint()))
 const rootStat=fs.statSync(path),original=fs.fsyncSync;let calls=0
 fs.fsyncSync=(fd:number)=>{const st=fs.fstatSync(fd);if(st.dev===rootStat.dev&&st.ino===rootStat.ino){calls++;throw Error('synthetic root sync failure')}return original(fd)}
 syncBuiltinESMExports()
 try{await assert.rejects(publish(catalog,job.job),{code:'storage_failed'})}finally{fs.fsyncSync=original;syncBuiltinESMExports()}
 assert.ok(calls>0);assert.equal((await catalog.query(scope,{type:'list'})).items.length,0)
 await resume(catalog,job.job)
 let afterCommit=false
 const exec=DatabaseSync.prototype.exec
 DatabaseSync.prototype.exec=function(sql:string){const result=exec.call(this,sql);if(sql==='COMMIT'){try{const r=this.prepare('SELECT revision FROM head').get();if(r?.revision!==null&&r?.revision!==undefined)afterCommit=true}catch{}}return result}
 fs.fsyncSync=(fd:number)=>{if(afterCommit)throw Error('postcommit sync would be observable');return original(fd)};syncBuiltinESMExports()
 try{assert.equal((await publish(catalog,job.job)).state,'published')}finally{DatabaseSync.prototype.exec=exec;fs.fsyncSync=original;syncBuiltinESMExports()}
 assert.equal(afterCommit,true);assert.equal((await catalog.query(scope,{type:'list'})).items.length,1)
})

test('input budgets validate empty archives and unsafe stored integers are rejected before bigint conversion',async()=>{
 const {catalog,path}=await fixture()
 for(const query of [{type:'list',limit:0},{type:'list',maxBytes:0},{type:'list',limit:101}] as const)await assert.rejects(catalog.query(scope,query),{code:'invalid_input'})
 await assert.rejects(catalog.query(scope,{type:'list',cursor:''}),{code:'invalid_cursor'})
 await assert.rejects(catalog.query(scope,{type:'list',maxBytes:1}),{code:'budget_exceeded'})
 const job=await begin(catalog),db=new DatabaseSync(join(location(path),'catalog.sqlite'))
 db.prepare('UPDATE jobs SET checkpoint=?').run(9007199254740992n);db.close()
 await assert.rejects(catalog.query(scope,{type:'status',job:job.job}),{code:'unsafe_store'})
})
test('two initial jobs cannot silently rebase or overwrite a newly published head',async()=>{
 const {catalog,ref}=await fixture(),a=await begin(catalog),b=await begin(catalog)
 await catalog.stage(scope,a.job,frames(conversation('a'),message(ref.id,'a'),end('a'),checkpoint()))
 await catalog.stage(scope,b.job,frames(conversation('b'),message(ref.id,'b'),end('b'),checkpoint()))
 await publish(catalog,a.job)
 await assert.rejects(publish(catalog,b.job),{code:'source_conflict'})
 assert.equal((await catalog.query(scope,{type:'status',job:b.job})).state,'conflict')
 assert.deepEqual((await catalog.query(scope,{type:'list'})).items.map(c=>c.id),['a'])
})

test('rollback preserves acknowledged inventory finality, while a nonfinal checkpoint cannot publish even with command assertion',async()=>{
 const {catalog,ref}=await fixture(),job=await begin(catalog)
 await catalog.stage(scope,job.job,frames(conversation('ack'),message(ref.id,'ack'),end('ack'),checkpoint('final')))
 await resume(catalog,job.job)
 await catalog.stage(scope,job.job,frames(conversation('unack'),message(ref.id,'unack')))
 const restored=await resume(catalog,job.job);assert.equal(restored.checkpoint?.position,'final')
 await publish(catalog,job.job)
 assert.deepEqual((await catalog.query(scope,{type:'list'})).items.map(c=>c.id),['ack'])
 const other=await fixture(),unfinished=await begin(other.catalog)
 await other.catalog.stage(scope,unfinished.job,frames({type:'checkpoint',sourceFingerprint:'fp',position:'page',inventoryComplete:false}))
 await assert.rejects(publish(other.catalog,unfinished.job),{code:'invalid_state'})
})
