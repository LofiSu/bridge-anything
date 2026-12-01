import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {fork} from 'node:child_process'
import {ArchiveCatalog,type RecordInput,type Counts,type State} from '../src/archive/catalog.ts'
import {ArchiveChunkStore} from '../src/archive/chunk-store.ts'
import {admitJob,jobCells,jobReadCells,jobCellNames,type Job} from '../src/archive/catalog-job-codec.ts'
const scope={principal:'owner',project:'project',source:'source'}
const uuid='00000000-0000-4000-8000-000000000000',hash='0'.repeat(64),max=Number.MAX_SAFE_INTEGER
const zero=():Counts=>({conversations:0,messages:0,failures:0,missing:0})
async function* frames(...r:RecordInput[]){yield* r}
function location(root:string){const digest=(s:string)=>createHash('sha256').update(s).digest('hex');return join(root,digest(scope.project),digest(scope.source),'v2')}
async function fixture(){const root=realpathSync(mkdtempSync(join(tmpdir(),'catalog-bounds-'))),chunks=new ArchiveChunkStore(root,{authorize:()=>true}),catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks});const ref=await chunks.putText(scope,(async function*(){yield 'x'})());return {root,chunks,catalog,ref}}
const begin=(catalog:ArchiveCatalog,startPosition='start')=>catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition,manifest:{history:true,raw:false,attachments:false}})
async function resume(catalog:ArchiveCatalog,job:string){const t=await catalog.command(scope,{type:'resume-token',job});return catalog.command(scope,{type:'resume',job,token:t.resume!,sourceFingerprint:'fp',adapterVersion:'v1'})}
function model(position:string):Job{return {rev:1,nonce:uuid,owner:scope.principal,base:null,state:'staging',fingerprint:'fp',adapter:'v1',checkpoint:0,position,manifest:{history:true,raw:false,attachments:false},counts:zero(),complete:'unknown',resume_hash:hash,checkpoint_counts:zero(),recovery:null,control:0,lease:''}}

test('SQL rejects forged numeric/nullable/direct TEXT and BLOB cells before actual StatementSync transfer',async()=>{
 const {root,catalog,ref}=await fixture(),job=await begin(catalog)
 await catalog.stage(scope,job.job,frames({type:'conversation',id:'c',title:'Chat'},{type:'message',conversation:'c',id:'m',role:'user',timestamp:null,content:ref.id},{type:'conversation-end',id:'c',semantics:'snapshot-retain'},{type:'failure',code:'source_error',record:'id'},{type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}))
 await catalog.command(scope,{type:'publish',job:job.job,completeness:'partial',sourceFingerprint:'fp',inventoryComplete:true})
 const db=new DatabaseSync(join(location(root),'catalog.sqlite')),prototype=Object.getPrototypeOf(db.prepare('SELECT 1')),originalGet=prototype.get,originalAll=prototype.all
 let invalid=0,maxTransfer=0,monitor=false
 const inspect=(value:unknown):void=>{
  if(!value||typeof value!=='object')return
  if(Array.isArray(value)){for(const r of value)inspect(r);return}
  const row=value as Record<string,unknown>;if(row._valid===0n||row._valid===0)invalid++
  for(const cell of Object.values(row)){if(typeof cell==='string'||cell instanceof Uint8Array){const size=typeof cell==='string'?Buffer.byteLength(cell):cell.byteLength;maxTransfer=Math.max(maxTransfer,size);assert.ok(size<65536,'oversized stored cell crossed StatementSync')}}
 }
 prototype.get=function(this:unknown,...args:unknown[]){const r=Reflect.apply(originalGet,this,args);if(monitor)inspect(r);return r}
 prototype.all=function(this:unknown,...args:unknown[]){const r=Reflect.apply(originalAll,this,args);if(monitor)inspect(r);return r}
 const cases=[
  {table:'head',fields:['revision','next_revision'],read:()=>catalog.query(scope,{type:'list'})},
  {table:'jobs',fields:['base','checkpoint','control'],read:()=>catalog.query(scope,{type:'status',job:job.job})},
  {table:'conversations',fields:['known','count','source_count','seen_count','next_pos','epoch','raw'],read:()=>catalog.query(scope,{type:'list'})},
  {table:'messages',fields:['grp','pos','seen','latest','epoch','stamp'],read:()=>catalog.query(scope,{type:'records',conversation:'c'})},
  {table:'facts',fields:['seq','epoch','data'],read:()=>catalog.query(scope,{type:'facts',job:job.job,kind:'failure'})},
 ]
 try{
  for(const item of cases)for(const field of item.fields)for(const type of ['text','blob']){
   const previous=db.prepare(`SELECT ${field} AS value FROM ${item.table} LIMIT 1`).get()!.value
   const payload=type==='text'?'X'.repeat(4*1024**2):Buffer.alloc(4*1024**2,0x58)
   db.prepare(`UPDATE ${item.table} SET ${field}=?`).run(payload);db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
   const before=invalid;monitor=true
   try{await assert.rejects(item.read(),{code:'unsafe_store'},item.table+'.'+field+':'+type)}finally{monitor=false;db.prepare(`UPDATE ${item.table} SET ${field}=?`).run(previous);db.exec('PRAGMA wal_checkpoint(TRUNCATE)')}
   assert.ok(invalid>before,'actual SQL invalid sentinel observed for '+item.table+'.'+field+':'+type)
  }
 }finally{monitor=false;prototype.get=originalGet;prototype.all=originalAll;db.close()}
 console.log('CATALOG_SQL_TRANSFER_EVIDENCE',JSON.stringify({forgedCellBytes:4*1024**2,maxTransferredCellBytes:maxTransfer,invalidRows:invalid}))
})

test('recovery epoch projections reject a forged oversized cell before transfer, then restore after repair',async()=>{
 const {root,catalog}=await fixture(),job=await begin(catalog)
 await catalog.stage(scope,job.job,frames({type:'conversation',id:'c',title:'Chat'}))
 const db=new DatabaseSync(join(location(root),'catalog.sqlite')),prototype=Object.getPrototypeOf(db.prepare('SELECT 1')),get=prototype.get,all=prototype.all
 db.prepare('UPDATE conversations SET epoch=?').run(Buffer.alloc(4*1024**2,1));db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
 let invalid=0
 const check=(row:Record<string,unknown>)=>{if(row._valid===0n||row._valid===0)invalid++;for(const value of Object.values(row))assert.ok(!(value instanceof Uint8Array)&&!(typeof value==='string'&&Buffer.byteLength(value)>=65536))}
 prototype.get=function(this:unknown,...args:unknown[]){const r=Reflect.apply(get,this,args) as Record<string,unknown>|undefined;if(r)check(r);return r}
 prototype.all=function(this:unknown,...args:unknown[]){const rows=Reflect.apply(all,this,args) as Record<string,unknown>[];for(const row of rows)check(row);return rows}
 try{await assert.rejects(resume(catalog,job.job),{code:'unsafe_store'});assert.ok(invalid>0)}finally{prototype.get=get;prototype.all=all;db.prepare('UPDATE conversations SET epoch=1').run();db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close()}
 assert.equal((await resume(catalog,job.job)).status.counts.conversations,0)
})

function payloadBytes(j:Job){return [j.owner,j.fingerprint,j.adapter,j.position].reduce((n,s)=>n+Buffer.byteLength(JSON.stringify(s))-2,0)}
test('actual seventeen-cell codec worst structural budget fits every legacy-admitted variable payload',()=>{
 const admission=model('');admission.owner='x';admission.fingerprint='x';admission.adapter='x';admission.manifest={history:true,raw:true,attachments:true};admitJob(admission)
 const minimum=Buffer.byteLength(JSON.stringify(admission))-payloadBytes(admission)
 let worst=0
 const large={conversations:max,messages:max,failures:max,missing:max}
 for(const state of ['preparing','staging','paused','recovering','cancelling','cancelled','conflict','published','failed'] as State[])for(const complete of ['unknown','complete','partial'] as const)for(let bits=0;bits<8;bits++)for(const base of [null,max])for(const lease of ['',uuid])for(const resumeHash of ['',hash])for(const phase of ['scan','messages','facts'] as const)for(const kind of ['failure','missing'] as const){
  const j:Job={...admission,rev:max,base,state,complete,checkpoint:max,control:max,lease,resume_hash:resumeHash,counts:large,checkpoint_counts:large,manifest:{history:!!(bits&1),raw:!!(bits&2),attachments:!!(bits&4)},recovery:{phase,ordinal:max,kind,seq:max}}
  for(const recovery of [j.recovery,null]){
   const cells=jobCells({...j,recovery}),bytes=Buffer.byteLength(JSON.stringify(cells))-payloadBytes(j);worst=Math.max(worst,bytes)
   const stored=Object.fromEntries(jobCellNames.map((name,i)=>[name,typeof cells[i]==='number'?BigInt(cells[i] as number):cells[i]]))
   assert.deepEqual(jobReadCells(stored),cells,'save/read budgets measure identical cells')
  }
 }
 assert.equal(minimum,500);assert.equal(worst,450);assert.ok(worst<=minimum)
 // Actual data are additive and unchanged, including escaped controls/Unicode.
 for(const text of ['\x01'.repeat(4096),'😀'.repeat(2048),'中'.repeat(4096),'plain']){const j={...admission,owner:text,fingerprint:text,adapter:text,position:text};assert.equal(Buffer.byteLength(JSON.stringify(j))-payloadBytes(j),minimum);assert.equal(Buffer.byteLength(JSON.stringify(jobCells(j)))-payloadBytes(j),Buffer.byteLength(JSON.stringify(jobCells(admission)))-payloadBytes(admission))}
 console.log('CATALOG_JOB_BUDGET_EVIDENCE',JSON.stringify({legacyMinimumStructuralBytes:minimum,storageWorstStructuralBytes:worst,reserveBytes:minimum-worst}))
})

function nearLimit(checkpoint:boolean){
 const make=(n:number)=>{const j=model('\x04'.repeat(n)+'😀');if(checkpoint){j.checkpoint=1;j.counts.conversations=1;j.checkpoint_counts.conversations=1;j.complete='complete';j.lease=uuid}return j}
 let low=0,high=16382
 while(low<high){const mid=Math.ceil((low+high)/2);try{admitJob(make(mid));low=mid}catch{high=mid-1}}
 const j=make(low);assert.ok(Buffer.byteLength(JSON.stringify(j))>65520);admitJob(j);assert.throws(()=>admitJob(make(low+1)),{code:'budget_exceeded'});return j.position
}
async function killAt(root:string,job:string,point:string){
 const child=fork(new URL('./helpers/archive-catalog-crash.ts',import.meta.url),[root,job,'resume',point,''],{stdio:['ignore','ignore','pipe','ipc']});let error='';child.stderr?.on('data',data=>error+=data)
 try{await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('crash timeout '+error)),20000);child.once('message',()=>{clearTimeout(timer);resolve()});child.once('exit',()=>{clearTimeout(timer);reject(Error('early exit '+error))});child.once('error',reject)});child.kill('SIGKILL');await new Promise<void>(r=>child.once('exit',()=>r()))}finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')}
 // Explicit fixture-only recovery after this exact child is confirmed dead.
 unlinkSync(join(location(root),'.catalog-writer'));const db=new DatabaseSync(join(location(root),'catalog.sqlite'));db.exec("UPDATE jobs SET lease=''");db.close()
}
test('max escaped native IDs and64 messages restore with near-limit accepted producer position across every crash batch',async()=>{
 const {root,catalog,ref}=await fixture(),position=nearLimit(true),job=await begin(catalog),ack='\x01'.repeat(4096),unack='\x02'.repeat(4096)
 await catalog.stage(scope,job.job,frames({type:'conversation',id:ack,title:'ack'},{type:'conversation-end',id:ack},{type:'checkpoint',position,sourceFingerprint:'fp',inventoryComplete:true}))
 assert.equal((await resume(catalog,job.job)).checkpoint?.position,position)
 for(const point of ['scan','messages','delete-batch','facts-last','complete']){
  async function* data():AsyncGenerator<RecordInput>{yield {type:'conversation',id:unack,title:'unack'};for(let i=0;i<64;i++)yield {type:'message',conversation:unack,id:'\x03'.repeat(4092)+String(i).padStart(4,'0'),role:'user',timestamp:null,content:ref.id}}
  await catalog.stage(scope,job.job,data());await killAt(root,job.job,point)
  const restored=await resume(catalog,job.job);assert.equal(restored.checkpoint?.position,position,point);assert.deepEqual(restored.status.counts,{conversations:1,messages:0,failures:0,missing:0})
  assert.equal((await resume(catalog,job.job)).checkpoint?.position,position)
 }
 await catalog.command(scope,{type:'publish',job:job.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
 assert.deepEqual((await catalog.query(scope,{type:'list'})).items.map(c=>c.id),[ack])
 console.log('CATALOG_MAX_ID_RECOVERY_EVIDENCE',JSON.stringify({idUnits:4096,messages:64,positionUnits:position.length,positionSerializedBytes:Buffer.byteLength(JSON.stringify(position)),crashPoints:5}))
})
test('near-limit originally admitted begin position remains exact during control/lease acquisition and retry',async()=>{
 const {catalog}=await fixture(),position=nearLimit(false),job=await begin(catalog,position)
 const cancelled=await catalog.command(scope,{type:'cancel',job:job.job});assert.equal(cancelled.state,'cancelled')
 const restored=await resume(catalog,job.job);assert.equal(restored.checkpoint?.position,position);assert.equal(restored.checkpoint?.epoch,0)
})

test('sparse interleaved revisions scan physical64-key windows and persist empty-filter high-water across kill',async()=>{
 const {root,catalog}=await fixture(),a=await begin(catalog),b=await begin(catalog)
 async function* other(start:number,end:number,ack=false):AsyncGenerator<RecordInput>{for(let i=start;i<end;i++){yield {type:'conversation',id:'other'+i,title:'Other revision'};yield {type:'conversation-end',id:'other'+i}}if(ack)yield {type:'checkpoint',position:'other-page',sourceFingerprint:'fp',inventoryComplete:false}}
 await catalog.stage(scope,b.job,other(0,200,true))
 await catalog.stage(scope,a.job,frames({type:'conversation',id:'ack',title:'A'},{type:'conversation-end',id:'ack'},{type:'checkpoint',position:'ack-page',sourceFingerprint:'fp',inventoryComplete:true}))
 await resume(catalog,b.job);await catalog.stage(scope,b.job,other(200,264))
 await resume(catalog,a.job);await catalog.stage(scope,a.job,frames({type:'conversation',id:'unack',title:'A unack'}))
 await killAt(root,a.job,'scan-window') // first64 physical rows all belong to B
 const db=new DatabaseSync(join(location(root),'catalog.sqlite')),prototype=Object.getPrototypeOf(db.prepare('SELECT 1')),all=prototype.all
 const windows:bigint[][]=[]
 prototype.all=function(this:unknown,...args:unknown[]){const rows=Reflect.apply(all,this,args) as Record<string,unknown>[];if(rows.length&&'rowid'in rows[0]!&&!('id'in rows[0]!)&&!('epoch'in rows[0]!)){assert.ok(rows.length<=64);windows.push(rows.map(row=>row.rowid as bigint))}return rows}
 let restored
 try{restored=await resume(catalog,a.job)}finally{prototype.all=all;db.close()}
 assert.equal(restored.checkpoint?.position,'ack-page');assert.equal(restored.status.counts.conversations,1)
 assert.ok(windows.length>=4);assert.equal(windows[0]?.[0],65n,'empty filtered first window was durably acknowledged')
 assert.equal((await catalog.query(scope,{type:'status',job:b.job})).counts.conversations,264)
 const verify=new DatabaseSync(join(location(root),'catalog.sqlite'));assert.equal(verify.prepare('SELECT count(*) AS n FROM conversations').get()!.n,265);verify.close()
 console.log('CATALOG_SPARSE_WINDOW_EVIDENCE',JSON.stringify({otherRevisionRows:264,windowLengths:windows.map(w=>w.length),resumedAfterOrdinal:64}))
})
