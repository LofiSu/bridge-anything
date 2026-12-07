import {fragmentRequest,readPublishedFragment,type CatalogSearchContext} from './catalog-reader.ts'
import {searchRequest,searchPublished} from './catalog-search.ts'
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { ChunkScope } from './chunk-store.ts'
import { admitJob, jobCells, jobReadCells, recoveryPhases, type Job, type Recovery } from './catalog-job-codec.ts'
import { columns, statement, safeRow, validRow, type Row } from './catalog-sql.ts'
import { ChunkHeaderError } from './chunk-store-header.ts'
import { CatalogStorage, digest, type Location } from './catalog-storage.ts'
import { CatalogError, fail, integer, rowBudget, string, type CatalogOptions, type Command, type Counts, type ExistingAttachment, type Manifest, type RecordInput, type Receipt, type ResumeResult, type Query, type Replies, type Status, type State, type Page, type Fact, type Message, type Conversation } from './catalog-types.ts'
export * from './catalog-types.ts'

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const hex=/^[0-9a-f]{64}$/
const states:readonly State[]=['preparing','staging','paused','recovering','cancelling','cancelled','conflict','published','failed']
const zero=():Counts=>({conversations:0,messages:0,failures:0,missing:0})
const json=(value:unknown)=>JSON.stringify(value)
function bounded(e:unknown):never {
 if(e instanceof CatalogError)throw e
 if(e instanceof ChunkHeaderError)fail(e.code)
 fail('storage_failed')
}
function validBool(value:unknown):boolean {if(typeof value!=='boolean')fail('invalid_input');return value}
function inputInteger(value:unknown,min:number,max:number):number {if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)fail('invalid_input');return value}
function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))fail('invalid_input');return value as Record<string,unknown>}
function parsed(value:unknown):unknown {if(typeof value!=='string'||Buffer.byteLength(value)>=65536)fail('unsafe_store');try{return JSON.parse(value)}catch{fail('unsafe_store')}}
function exactKeys(value:Record<string,unknown>,keys:string[]){if(Object.keys(value).sort().join(',')!==keys.sort().join(','))fail('invalid_input')}
function counts(value:unknown):Counts {const decoded=parsed(value);if(Array.isArray(decoded)){if(decoded.length!==5||decoded[0]!==1)fail('unsafe_store');return {conversations:integer(decoded[1]),messages:integer(decoded[2]),failures:integer(decoded[3]),missing:integer(decoded[4])}}const c=object(decoded);exactKeys(c,['conversations','messages','failures','missing']);return {conversations:integer(c.conversations),messages:integer(c.messages),failures:integer(c.failures),missing:integer(c.missing)}}
function manifest(value:unknown):Manifest {const m=object(value);exactKeys(m,['history','raw','attachments']);return {history:validBool(m.history),raw:validBool(m.raw),attachments:validBool(m.attachments)}}
function increment(value:number){if(!Number.isSafeInteger(value+1))fail('budget_exceeded');return value+1}
function blob(value:unknown):string {if(typeof value!=='string'||!uuid.test(value))fail('invalid_reference');return value}
interface Conv {rev:number;id:string;title:string;raw:string|null;state:'open'|'complete'|'finalizing';semantics:'delta'|'snapshot-retain'|'snapshot-import'|null;known:number;count:number;source_count:number|null;seen_count:number;next_pos:number;epoch:number}
interface Msg {rev:number;conv:string;id:string;role:string;stamp:string|null;content:string;raw:string|null;attachments:ExistingAttachment[];logical:string;grp:number;pos:number;seen:number|null;latest:number|null;epoch:number}
const jobText=['nonce','owner','state','fingerprint','adapter','position','manifest','counts','complete','resume_hash','checkpoint_counts','recovery','lease']
const convText=['id','title','raw','state','semantics']
const msgText=['conv','id','role','stamp','content','raw','attachments','logical']
const jobColumns=columns(jobText,['rev','base','checkpoint','control'],['base'])
const convColumns=columns(convText,['rev','known','count','source_count','seen_count','next_pos','epoch'],['raw','semantics','source_count'])
const msgColumns=columns(msgText,['rev','grp','pos','seen','latest','epoch'],['stamp','raw','seen','latest'])
const factColumns=columns(['data'],['seq','epoch'])
const ordinalColumns=columns([],['rowid'])
const recoveryConversationColumns=columns(['id'],['rowid','epoch'])
const recoveryMessageColumns=columns(['id'],[])
const recoveryFactColumns=columns([],['seq','epoch'])
const headColumns=columns(['cursor_key'],['id','revision','next_revision'],['revision'])
function readJob(row:Row):Job {
 try{
  validRow(row);rowBudget(jobReadCells(row))
  const state=string(row.state,16) as State;if(!states.includes(state))fail('unsafe_store')
  const complete=string(row.complete,8) as Job['complete'];if(!['unknown','complete','partial'].includes(complete))fail('unsafe_store')
  const nonce=string(row.nonce,36),lease=string(row.lease,36,true),resume_hash=string(row.resume_hash,64,true)
  if(!uuid.test(nonce)||(lease!==''&&!uuid.test(lease))||(resume_hash!==''&&!hex.test(resume_hash)))fail('unsafe_store')
  const recoveryValue=parsed(row.recovery);let recovery:Recovery|null=null
  if(Array.isArray(recoveryValue)){
   if(recoveryValue.length!==5||recoveryValue[0]!==1)fail('unsafe_store')
   const phase=integer(recoveryValue[1]),ordinal=integer(recoveryValue[2]),kind=integer(recoveryValue[3]),seq=integer(recoveryValue[4])
   if(phase>=recoveryPhases.length||kind>1||([1,4,5,6].includes(phase)&&ordinal===0))fail('unsafe_store')
   recovery={phase:recoveryPhases[phase]!,ordinal,kind:kind===0?'failure':'missing',seq}
  }else if(recoveryValue!==null){
   // Old pre-integration jobs can restart the idempotent initial-source rollback
   // from the beginning; no old ID-order cursor is reinterpreted as a row ordinal.
   const r=object(recoveryValue);exactKeys(r,['phase','after','conversation','message','kind','seq'])
   if(!['scan','messages','facts'].includes(r.phase as string)||!['failure','missing'].includes(r.kind as string))fail('unsafe_store')
   for(const k of ['after','conversation','message'])if(r[k]!==null)string(r[k],4096)
   integer(r.seq);recovery={phase:'scan',ordinal:0,kind:'failure',seq:0}
  }
  const manifestValue=parsed(row.manifest);let requested:Manifest
  if(Array.isArray(manifestValue)){if(manifestValue.length!==2||manifestValue[0]!==1)fail('unsafe_store');const bits=integer(manifestValue[1]);if(bits>7)fail('unsafe_store');requested={history:!!(bits&1),raw:!!(bits&2),attachments:!!(bits&4)}}else requested=manifest(manifestValue)
  return {rev:integer(row.rev,1),nonce,owner:string(row.owner,4096),base:row.base===null?null:integer(row.base,1),state,fingerprint:string(row.fingerprint,4096),adapter:string(row.adapter,256),checkpoint:integer(row.checkpoint),position:string(row.position,16384,true),manifest:requested,counts:counts(row.counts),complete,resume_hash,checkpoint_counts:counts(row.checkpoint_counts),recovery,control:integer(row.control),lease}
 }catch{fail('unsafe_store')}
}
function readConv(row:Row):Conv {
 try{
  safeRow(row);const state=string(row.state,16) as Conv['state'],semantics=row.semantics===null?null:string(row.semantics,16) as Conv['semantics']
  if(!['open','complete','finalizing'].includes(state)||(semantics!==null&&!['delta','snapshot-retain','snapshot-import'].includes(semantics)))fail('unsafe_store')
  const known=integer(row.known);if(known>1)fail('unsafe_store')
  const c={rev:integer(row.rev,1),id:string(row.id,4096),title:string(row.title,4096,true),raw:row.raw===null?null:blob(row.raw),state,semantics,known,count:integer(row.count),source_count:row.source_count===null?null:integer(row.source_count),seen_count:integer(row.seen_count),next_pos:integer(row.next_pos),epoch:integer(row.epoch)}
  if((known===0&&c.source_count!==null)||(known===1&&(c.source_count===null||c.source_count>c.count)))fail('unsafe_store')
  return c
 }catch{fail('unsafe_store')}
}
function attachments(value:unknown):ExistingAttachment[]{
 if(!Array.isArray(value)||value.length>128)fail('invalid_input')
 return value.map(item=>{const a=object(item);exactKeys(a,['id','fileName','sha256','size']);const sha256=string(a.sha256,64);if(!hex.test(sha256))fail('invalid_input');return {id:string(a.id,4096),fileName:string(a.fileName,4096,true),sha256,size:inputInteger(a.size,0,Number.MAX_SAFE_INTEGER)}})
}
function readMsg(row:Row):Msg {
 try{
  validRow(row);const grp=integer(row.grp),seen=row.seen===null?null:integer(row.seen),latest=row.latest===null?null:integer(row.latest)
  if(grp>1||(latest!==null&&latest>1))fail('unsafe_store')
  const logical=string(row.logical,64);if(!hex.test(logical))fail('unsafe_store')
  const m:Msg={rev:integer(row.rev,1),conv:string(row.conv,4096),id:string(row.id,4096),role:string(row.role,256),stamp:row.stamp===null?null:string(row.stamp,256,true),content:blob(row.content),raw:row.raw===null?null:blob(row.raw),attachments:attachments(parsed(row.attachments)),logical,grp,pos:integer(row.pos),seen,latest,epoch:integer(row.epoch)}
  rowBudget(m);return m
 }catch{fail('unsafe_store')}
}
function jobId(j:Pick<Job,'rev'|'nonce'>){return Buffer.from(json({rev:j.rev,nonce:j.nonce})).toString('base64url')}
function decodeJob(value:unknown):{rev:number;nonce:string}{
 try{
  const token=string(value,256);if(!/^[A-Za-z0-9_-]+$/.test(token))fail('job_not_found')
  const v=object(JSON.parse(Buffer.from(token,'base64url').toString()));exactKeys(v,['rev','nonce'])
  const id={rev:integer(v.rev,1),nonce:string(v.nonce,36)}
  if(!uuid.test(id.nonce)||jobId(id)!==token)fail('job_not_found');return id
 }catch{fail('job_not_found')}
}
function constant(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}
function status(j:Job):Status{return{job:jobId(j),base:j.base,revision:j.state==='published'?j.rev:null,state:j.state,checkpoint:j.checkpoint,leaseActive:j.lease!=='',counts:{...j.counts},completeness:j.state==='published'?j.complete:'unknown'}}
function token(j:Job):string {const value=randomBytes(32).toString('base64url');j.resume_hash=digest(value);return value}
interface Session {scope:Readonly<ChunkScope>;storage:CatalogStorage;loc:Location;db:DatabaseSync;signal?:AbortSignal}
interface Producer extends Session {job:Job;nonce:string;control:number}
const notifications=new Map<string,()=>void>()
const yieldTurn=()=>new Promise<void>(resolve=>setImmediate(resolve))
// Reserve two writes for conversation and owner-job progress in every data batch.
const writeBatch=62

/** Source-private durable metadata over independently sealed, scoped chunks.
 * Existing-source jobs copy immutable metadata before accepting producer frames.
 */
export class ArchiveCatalog {
 private readonly root:string
 private readonly options:CatalogOptions
 private readonly maxRecords:number
 private readonly walBudget:number
 constructor(root:string,options:CatalogOptions){
  if(typeof root!=='string'||root.includes('\0')||!options||typeof options.authorize!=='function'||!options.chunks||typeof options.chunks.stat!=='function'||(options.verifyAttachment!==undefined&&typeof options.verifyAttachment!=='function'))fail('invalid_input')
  this.root=root;this.options=options;this.maxRecords=options.maxJobRecords??1000000;this.walBudget=options.maxWalValidationBytes??64*1024**2
  inputInteger(this.maxRecords,1,Number.MAX_SAFE_INTEGER);inputInteger(this.walBudget,1,Number.MAX_SAFE_INTEGER)
 }
 private scope(input:ChunkScope):Readonly<ChunkScope>{const s=object(input);return Object.freeze({principal:string(s.principal,4096),project:string(s.project,4096),source:string(s.source,4096)})}
 private check(scope:Readonly<ChunkScope>,signal?:AbortSignal){
  let allowed=false;try{allowed=this.options.authorize(scope)===true}catch{}
  if(!allowed)fail('forbidden');if(signal?.aborted)fail('cancelled')
 }
 private storage(scope:Readonly<ChunkScope>){return new CatalogStorage(this.root,scope,()=>this.check(scope),this.walBudget)}
 private head(db:DatabaseSync):{revision:number|null;next:number;key:string}{
  const rows=statement(db,`SELECT ${headColumns} FROM head LIMIT 2`).all()
  const h=rows[0];if(h)validRow(h);if(rows.length!==1||!h||integer(h.id,1)!==1||typeof h.cursor_key!=='string'||!hex.test(h.cursor_key))fail('unsafe_store')
  return {revision:h.revision===null?null:integer(h.revision,1),next:integer(h.next_revision,1),key:h.cursor_key}
 }
 private job(s:Session,id:string):Job {
  const decoded=decodeJob(id),r=statement(s.db,`SELECT ${jobColumns} FROM jobs WHERE rev=?`).get(decoded.rev)
  if(!r)fail('job_not_found');const j=readJob(r)
  if(!constant(j.nonce,decoded.nonce)||!constant(j.owner,s.scope.principal))fail('job_not_found')
  return j
 }
 private save(db:DatabaseSync,j:Job){
  const cells=jobCells(j);rowBudget(cells)
  statement(db,'UPDATE jobs SET state=?,checkpoint=?,position=?,manifest=?,counts=?,complete=?,resume_hash=?,checkpoint_counts=?,recovery=?,control=?,lease=? WHERE rev=? AND nonce=?').run(j.state,j.checkpoint,j.position,cells[9]!,cells[10]!,j.complete,j.resume_hash,cells[13]!,cells[14]!,j.control,j.lease,j.rev,j.nonce)
 }
 private transaction<T>(s:Session,body:()=>T,signal=s.signal):T {
  this.check(s.scope,signal);s.loc.validate()
  // Catalog control opens must see a complete, strictly validated WAL. Disable
  // automatic WAL reuse (which leaves stale salt tails) and truncate before each
  // bounded write batch, never as propagating work after visibility COMMIT.
  const checkpoint=statement(s.db,'PRAGMA wal_checkpoint(TRUNCATE)').get()
  if(!checkpoint||integer(checkpoint.busy)!==0)fail('write_conflict')
  this.check(s.scope,signal);s.loc.validate();s.db.exec('BEGIN IMMEDIATE')
  try{this.check(s.scope,signal);const result=body();this.check(s.scope,signal);s.loc.validate();s.db.exec('COMMIT');return result}catch(e){try{s.db.exec('ROLLBACK')}catch{}throw e}
 }
 private active(p:Producer):Job {
  this.check(p.scope,p.signal);p.loc.validate();const j=this.job(p,jobId(p.job))
  if(j.lease!==p.nonce||j.control!==p.control||j.state==='cancelling'||j.state==='cancelled')fail('cancelled')
  if(!['preparing','staging','recovering'].includes(j.state))fail('invalid_state')
  if(this.head(p.db).revision!==j.base)fail('source_conflict')
  return j
 }
 private async withProducer<T>(scope:Readonly<ChunkScope>,id:string,signal:AbortSignal|undefined,mode:'stage'|'resume'|'publish',body:(p:Producer)=>Promise<T>,resumeAuth?:{token:string;fingerprint:string;adapter:string}):Promise<T>{
  const storage=this.storage(scope),loc=storage.location(false);if(!loc)fail('job_not_found')
  const release=storage.acquire(loc);let db:DatabaseSync|undefined,p:Producer|undefined
  try{
   this.check(scope,signal);db=storage.open(loc,true);if(!db)fail('job_not_found')
   const s:Session={scope,storage,loc,db,signal};let j=this.job(s,id)
   if(mode==='resume'?!['preparing','staging','paused','cancelled','failed','recovering'].includes(j.state):mode==='publish'?!['staging','paused'].includes(j.state):j.state!=='staging')fail('invalid_state')
   if(j.lease){
    // The filesystem writer lock is held exclusively here. A revoked producer
    // can leave its durable lease behind because revocation forbids cleanup.
    // Recovery requires the owner's current resume token before changing it.
    if(mode!=='resume'||!resumeAuth||!constant(j.fingerprint,resumeAuth.fingerprint)||!constant(j.adapter,resumeAuth.adapter)||!/^[A-Za-z0-9_-]{43}$/.test(resumeAuth.token)||!constant(j.resume_hash,digest(resumeAuth.token)))fail('write_conflict')
    this.transaction(s,()=>{const current=this.job(s,id);if(current.lease!==j.lease||current.control!==j.control)fail('write_conflict');current.lease='';this.save(db!,current)})
    j=this.job(s,id)
   }
   const nonce=randomUUID(),control=j.control
   this.transaction(s,()=>{
    j=this.job(s,id);if(j.lease||j.control!==control)fail('write_conflict')
    if(this.head(db!).revision!==j.base){j.state='conflict';this.save(db!,j);return}
    j.lease=nonce;j.state=mode==='resume'?'recovering':'staging';this.save(db!,j)
   })
   if(j.state==='conflict')fail('source_conflict')
   p={...s,job:j,nonce,control};return await body(p)
  }catch(e){
   if(p){try{
    this.transaction({...p,signal:undefined},()=>{
     const j=this.job(p!,id);if(j.lease!==p!.nonce)return
     if(j.control!==p!.control){if(j.state==='cancelling')j.state='cancelled'}
     else if(j.state!=='published'){
      if(e instanceof CatalogError&&e.code==='source_conflict')j.state='conflict'
      else if(e instanceof CatalogError&&e.code==='cancelled')j.state='paused'
      else if(!(e instanceof CatalogError&&['forbidden','unsafe_store','storage_failed'].includes(e.code)))j.state='failed'
     }
     if(j.state==='failed'&&!j.recovery?.phase.startsWith('copy-')&&e instanceof CatalogError&&['invalid_input','duplicate_record','invalid_reference','budget_exceeded'].includes(e.code)){
      const seq=increment(j.counts.failures)
      statement(p!.db,'INSERT INTO facts VALUES (?,?,?,?,?)').run(j.rev,'failure',seq,json({code:'catalog_'+e.code,record:'input'}),increment(j.checkpoint))
      j.counts.failures=seq
     }
     j.lease='';this.save(p!.db,j)
    },undefined)
   }catch{/* Revocation/uncertain storage preserves last durable state. */}}
   throw e
  }finally{
   if(p){try{
    this.transaction({...p,signal:undefined},()=>{const j=this.job(p!,id);if(j.lease===p!.nonce){if(j.state==='cancelling')j.state='cancelled';j.lease='';this.save(p!.db,j)}},undefined)
   }catch{}}
   try{db?.close()}catch{}release()
  }
 }
 private receipt(j:Job,resume:string|null):Receipt{return{...status(j),leaseActive:false,resume}}
 async command<C extends Command>(input:ChunkScope,command:C,options:{signal?:AbortSignal}={}):Promise<C['type'] extends 'resume'?ResumeResult:Receipt>{
  try{
   const scope=this.scope(input);this.check(scope,options.signal);object(command)
   const result=await this.runCommand(scope,command,options.signal)
   return result as C['type'] extends 'resume'?ResumeResult:Receipt
  }catch(e){return bounded(e)}
 }
 private async runCommand(scope:Readonly<ChunkScope>,command:Command,signal?:AbortSignal):Promise<Receipt|ResumeResult>{
  if(command.type==='begin'){
   const fingerprint=string(command.sourceFingerprint,4096),adapter=string(command.adapterVersion,256),position=string(command.startPosition,16384,true),m=manifest(command.manifest)
   const storage=this.storage(scope),loc=storage.location(true)!;const release=storage.acquire(loc);let db:DatabaseSync|undefined
   try{
    db=storage.open(loc,true,true)!;const s={scope,storage,loc,db,signal}
    return this.transaction(s,()=>{
     const h=this.head(db!)
     const j:Job={rev:h.next,nonce:randomUUID(),owner:scope.principal,base:h.revision,state:h.revision===null?'staging':'preparing',fingerprint,adapter,checkpoint:0,position,manifest:m,counts:zero(),complete:'unknown',resume_hash:'',checkpoint_counts:zero(),recovery:h.revision===null?null:{phase:'copy-scan',ordinal:0,kind:'failure',seq:0},control:0,lease:''}
     const resume=token(j);admitJob({...j,base:null,state:'staging',recovery:null});rowBudget(jobCells(j))
     statement(db!,'INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...jobCells(j))
     statement(db!,'UPDATE head SET next_revision=? WHERE id=1').run(increment(h.next));loc.sync()
     return this.receipt(j,resume)
    })
   }finally{try{db?.close()}catch{}release()}
  }
  if(command.type==='cancel'||command.type==='resume-token'){
   // Intentionally bypass producer lease: this path only writes owner control.
   const storage=this.storage(scope),loc=storage.location(false);if(!loc)fail('job_not_found')
   let db:DatabaseSync|undefined
   try{
    db=storage.open(loc,true);if(!db)fail('job_not_found');const s={scope,storage,loc,db,signal}
    const result=this.transaction(s,()=>{
     const j=this.job(s,command.job);if(['published','conflict'].includes(j.state))fail('invalid_state')
     let resume:string|null=null
     if(command.type==='cancel'){
      if(!['cancelling','cancelled'].includes(j.state)){j.control=increment(j.control);j.state=j.lease?'cancelling':'cancelled';j.resume_hash='';this.save(db!,j)}
     }else{resume=token(j);this.save(db!,j)}
     return {...status(j),resume}
    })
    if(command.type==='cancel'){
     notifications.get(loc.path)?.()
     if(result.state==='cancelling'){
      // An active producer owns the physical lock and will settle cancellation.
      // If revocation left only the SQL lease, the owner can settle it here.
      let release:(()=>void)|undefined
      try{release=storage.acquire(loc)}catch(e){if(!(e instanceof CatalogError&&e.code==='write_conflict'))throw e}
      if(release)try{
       return this.transaction(s,()=>{
        const j=this.job(s,command.job)
        if(j.state==='cancelling'){j.lease='';j.state='cancelled';this.save(db!,j)}
        return {...status(j),resume:null}
       })
      }finally{release()}
     }
    }
    return result
   }finally{try{db?.close()}catch{}}
  }
  if(command.type==='resume'){
   string(command.sourceFingerprint,4096);string(command.adapterVersion,256);const supplied=string(command.token,128)
   return await this.withProducer(scope,command.job,signal,'resume',async p=>{
    let resume=''
    this.transaction(p,()=>{
     const j=this.active(p)
     if(!constant(j.fingerprint,command.sourceFingerprint)||!constant(j.adapter,command.adapterVersion))fail('source_conflict')
     if(!/^[A-Za-z0-9_-]{43}$/.test(supplied)||!constant(j.resume_hash,digest(supplied)))fail('invalid_token')
     if(!j.recovery||j.recovery.phase==='finalizing')j.recovery={phase:'scan',ordinal:0,kind:'failure',seq:0}
     j.state='recovering';j.resume_hash='';this.save(p.db,j)
    })
    if(this.active(p).recovery?.phase.startsWith('copy-'))await this.prepare(p)
    else await this.recover(p)
    const j=this.transaction(p,()=>{const j=this.active(p);j.state='staging';j.recovery=null;j.counts={...j.checkpoint_counts};resume=token(j);j.lease='';this.save(p.db,j);return j})
    return {status:this.receipt(j,resume),checkpoint:{epoch:j.checkpoint,position:j.position,sourceFingerprint:j.fingerprint,adapterVersion:j.adapter}}
   },{token:supplied,fingerprint:command.sourceFingerprint,adapter:command.adapterVersion})
  }
  if(command.type==='publish'){
   if(!['complete','partial'].includes(command.completeness))fail('invalid_input');string(command.sourceFingerprint,4096);validBool(command.inventoryComplete)
   return await this.withProducer(scope,command.job,signal,'publish',async p=>{
    const initial=this.active(p)
    if(initial.fingerprint!==command.sourceFingerprint)fail('source_conflict')
    if(!command.inventoryComplete||!initial.checkpoint||initial.recovery)fail('invalid_state')
    if(command.completeness==='complete'&&(initial.counts.failures||initial.counts.missing))fail('invalid_state')
    if(json(initial.counts)!==json(initial.checkpoint_counts))fail('invalid_state')
    await this.validatePublication(p,command.completeness)
    const j=this.transaction(p,()=>{
     const j=this.active(p)
     if(!this.finalCheckpoint(p.db,j)||!command.inventoryComplete)fail('invalid_state')
     p.loc.sync();this.active(p)
     statement(p.db,'UPDATE head SET revision=? WHERE id=1').run(j.rev)
     j.state='published';j.complete=command.completeness;j.lease='';j.resume_hash='';this.save(p.db,j);return j
    })
    return this.receipt(j,null)
   })
  }
  fail('invalid_input')
 }
 private conv(db:DatabaseSync,rev:number,id:string):Conv|undefined {const r=statement(db,`SELECT ${convColumns} FROM conversations WHERE rev=? AND id=?`).get(rev,id);return r?readConv(r):undefined}
 private saveConv(db:DatabaseSync,c:Conv){rowBudget(c);statement(db,'INSERT INTO conversations VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(rev,id) DO UPDATE SET title=excluded.title,raw=excluded.raw,state=excluded.state,semantics=excluded.semantics,known=excluded.known,count=excluded.count,source_count=excluded.source_count,seen_count=excluded.seen_count,next_pos=excluded.next_pos,epoch=excluded.epoch').run(c.rev,c.id,c.title,c.raw,c.state,c.semantics,c.known,c.count,c.source_count,c.seen_count,c.next_pos,c.epoch)}
 private saveMsg(db:DatabaseSync,m:Msg){rowBudget(m);statement(db,'INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(rev,conv,id) DO UPDATE SET role=excluded.role,stamp=excluded.stamp,content=excluded.content,raw=excluded.raw,attachments=excluded.attachments,logical=excluded.logical,grp=excluded.grp,pos=excluded.pos,seen=excluded.seen,latest=excluded.latest,epoch=excluded.epoch').run(m.rev,m.conv,m.id,m.role,m.stamp,m.content,m.raw,json(m.attachments),m.logical,m.grp,m.pos,m.seen,m.latest,m.epoch)}
 private reference(scope:Readonly<ChunkScope>,id:unknown,kind:'text'|'raw-json') {
  const value=blob(id)
  try{const ref=this.options.chunks.stat(scope,value);if(ref.kind!==kind)fail('invalid_reference');return ref}catch(e){this.check(scope);if(e instanceof CatalogError)throw e;fail('invalid_reference')}
 }
 private verifyAttachments(scope:Readonly<ChunkScope>,values:ExistingAttachment[]){
  for(const a of values){this.check(scope);let valid=false;try{valid=this.options.verifyAttachment?.(scope,Object.freeze({...a}))===true}catch{}this.check(scope);if(!valid)fail('invalid_reference')}
 }
 private recordBudget(j:Job){const n=j.counts.conversations+j.counts.messages+j.counts.failures+j.counts.missing;if(!Number.isSafeInteger(n)||n>this.maxRecords)fail('budget_exceeded')}
 private async next(p:Producer,it:AsyncIterator<RecordInput>):Promise<IteratorResult<RecordInput>> {
  this.active(p)
  let timer:ReturnType<typeof setTimeout>|undefined,done=false,listener:(()=>void)|undefined
  const interrupted=new Promise<never>((_,reject)=>{
   const check=()=>{
    if(done)return
    try{this.active(p)}catch(e){reject(e);return}
    timer=setTimeout(check,100)
   }
   listener=()=>{if(timer)clearTimeout(timer);check()}
   notifications.set(p.loc.path,listener)
   p.signal?.addEventListener('abort',listener,{once:true})
   timer=setTimeout(check,100)
  })
  // Attach handlers immediately: a late next rejection must never become an
  // unhandled rejection, and a late value never reaches record processing.
  const pending=Promise.resolve().then(()=>{this.active(p);return it.next()})
  try{const result=await Promise.race([pending,interrupted]);this.active(p);return result}
  finally{done=true;if(timer)clearTimeout(timer);if(notifications.get(p.loc.path)===listener)notifications.delete(p.loc.path);if(listener)p.signal?.removeEventListener('abort',listener)}
 }
 async stage(input:ChunkScope,id:string,records:AsyncIterable<RecordInput>,options:{signal?:AbortSignal}={}):Promise<Receipt>{
  try{
   const scope=this.scope(input);this.check(scope,options.signal)
   if(!records||typeof records[Symbol.asyncIterator]!=='function')fail('invalid_input')
   return await this.withProducer(scope,id,options.signal,'stage',async p=>{
    const it=records[Symbol.asyncIterator]();let ended=false,resume:string|null=null
    try{
     while(true){
      const next=await this.next(p,it);if(next.done){ended=true;break}
      const value=next.value;object(value);rowBudget(value)
      if(value.type==='conversation-end'){await this.endConversation(p,value);continue}
      resume=this.transaction(p,()=>this.record(p,value)??resume)
     }
     const j=this.transaction(p,()=>{const j=this.active(p);j.state='paused';j.lease='';resume=token(j);this.save(p.db,j);return j})
     return this.receipt(j,resume)
    }finally{
     if(!ended&&it.return){try{void Promise.resolve(it.return()).catch(()=>{})}catch{/* Arbitrary producer cleanup cannot hold the lease. */}}
    }
   })
  }catch(e){return bounded(e)}
 }
 private record(p:Producer,value:RecordInput):string|null {
  const j=this.active(p),epoch=increment(j.checkpoint)
  if(value.type==='checkpoint'){
   const position=string(value.position,16384,true);string(value.sourceFingerprint,4096);validBool(value.inventoryComplete)
   if(value.sourceFingerprint!==j.fingerprint)fail('source_conflict')
   if(statement(p.db,"SELECT 1 AS present FROM conversations WHERE rev=? AND state!='complete' LIMIT 1").get(j.rev))fail('invalid_state')
   j.checkpoint=epoch;j.position=position;j.checkpoint_counts={...j.counts};j.complete=value.inventoryComplete?'complete':'unknown'
   const resume=token(j);admitJob(j);this.save(p.db,j);return resume
  }
  if(value.type==='conversation'){
   const id=string(value.id,4096),title=string(value.title,4096,true)
   const previous=this.conv(p.db,j.rev,id)
   if(previous&&previous.epoch!==0)fail('duplicate_record')
   const raw=value.raw===undefined?previous?.raw??null:this.reference(p.scope,value.raw,'raw-json').id
   const c:Conv=previous?{...previous,title,raw,state:'open',semantics:null,seen_count:0,epoch}:{rev:j.rev,id,title,raw,state:'open',semantics:null,known:0,count:0,source_count:null,seen_count:0,next_pos:0,epoch}
   if(!previous)j.counts.conversations=increment(j.counts.conversations);this.recordBudget(j);this.saveConv(p.db,c)
  }else if(value.type==='message'){
   const conversation=string(value.conversation,4096),id=string(value.id,4096),role=string(value.role,256),stamp=value.timestamp===null?null:string(value.timestamp,256,true)
   const c=this.conv(p.db,j.rev,conversation);if(!c||c.state!=='open'||c.epoch!==epoch)fail('invalid_state')
   const previousRow=statement(p.db,`SELECT ${msgColumns} FROM messages WHERE rev=? AND conv=? AND id=?`).get(j.rev,conversation,id)
   const previous=previousRow?readMsg(previousRow):undefined;if(previous?.seen!==null&&previous!==undefined)fail('duplicate_record')
   const content=this.reference(p.scope,value.content,'text'),raw=value.raw===undefined?undefined:this.reference(p.scope,value.raw,'raw-json')
   const logical=digest(json({v:1,role,stamp,text:content.sha256,units:content.codeUnits,raw:raw?.tokenSha256??null}))
   const attached=value.attachments===undefined?(previous?.logical===logical?previous.attachments:[]):attachments(value.attachments);this.verifyAttachments(p.scope,attached)
   if(value.inLatestSource!==undefined&&typeof value.inLatestSource!=='boolean')fail('invalid_input')
   const m:Msg={rev:j.rev,conv:conversation,id,role,stamp,content:content.id,raw:raw?.id??null,attachments:attached,logical,grp:0,pos:previous?.pos??c.next_pos,seen:c.seen_count,latest:value.inLatestSource===undefined?null:Number(value.inLatestSource),epoch}
   c.seen_count=increment(c.seen_count);if(!previous){c.next_pos=increment(c.next_pos);c.count=increment(c.count);j.counts.messages=increment(j.counts.messages)}
   this.recordBudget(j);this.saveMsg(p.db,m);this.saveConv(p.db,c)
  }else if(value.type==='failure'||value.type==='missing'){
   // Fact codes are identifiers, never arbitrary upstream diagnostic strings.
   const code=string(value.code,128);if(!/^[A-Za-z0-9_.:-]+$/.test(code))fail('invalid_input')
   let data:Fact
   if(value.type==='failure'){data={code,record:string(value.record,4096,true)};j.counts.failures=increment(j.counts.failures)}
   else{if(!['history','raw','attachments'].includes(value.capability))fail('invalid_input');data={code,capability:value.capability};j.counts.missing=increment(j.counts.missing)}
   rowBudget(data);this.recordBudget(j)
   statement(p.db,'INSERT INTO facts VALUES (?,?,?,?,?)').run(j.rev,value.type,value.type==='failure'?j.counts.failures:j.counts.missing,json(data),epoch)
  }else fail('invalid_input')
  this.save(p.db,j);return null
 }
 private ordinal(db:DatabaseSync,table:'conversations'|'messages',rev:number,id:string,conversation?:string):number {
  const row=statement(db,`SELECT ${ordinalColumns} FROM ${table} WHERE rev=? AND ${table==='messages'?'conv=? AND ':''}id=?`).get(...(table==='messages'?[rev,conversation!,id]:[rev,id]))
  if(!row)fail('unsafe_store');validRow(row);return integer(row.rowid,1)
 }
 private conversationAt(db:DatabaseSync,rev:number,ordinal:number):Conv {
  const row=statement(db,`SELECT ${convColumns} FROM conversations WHERE rev=? AND rowid=?`).get(rev,ordinal)
  if(!row)fail('unsafe_store');return readConv(row)
 }
 /** Reread the immutable base row's order key rather than persisting native IDs. */
 private orderedBatch(db:DatabaseSync,rev:number,conv:string,after:number):Msg[] {
  let key:Msg|undefined
  if(after){const row=statement(db,`SELECT ${msgColumns} FROM messages WHERE rev=? AND conv=? AND rowid=?`).get(rev,conv,after);if(!row)fail('unsafe_store');key=readMsg(row)}
  const rows=key?statement(db,`SELECT ${msgColumns} FROM messages WHERE rev=? AND conv=? AND (grp,pos,id)>(?,?,?) ORDER BY grp,pos,id LIMIT ${writeBatch}`).all(rev,conv,key.grp,key.pos,key.id):statement(db,`SELECT ${msgColumns} FROM messages WHERE rev=? AND conv=? ORDER BY grp,pos,id LIMIT ${writeBatch}`).all(rev,conv)
  return rows.map(readMsg)
 }
 private copyMessages(p:Producer,j:Job,c:Conv,source:Conv,r:Recovery,preparing:boolean):boolean {
  const rows=this.orderedBatch(p.db,source.rev,source.id,r.seq)
  for(const m of rows){
   r.seq=this.ordinal(p.db,'messages',source.rev,m.id,source.id)
   this.saveMsg(p.db,{...m,rev:j.rev,grp:0,pos:c.next_pos,seen:null,epoch:0})
   c.count=increment(c.count);c.next_pos=increment(c.next_pos)
   if(preparing)j.counts.messages=increment(j.counts.messages)
  }
  if(rows.length<writeBatch){
   if(c.count!==source.count)fail('unsafe_store')
   c.state='complete';c.known=source.known;c.source_count=source.source_count;c.seen_count=0;c.epoch=0
  }
  this.recordBudget(preparing?{...j,counts:{...j.counts,failures:0,missing:0}}:j);this.saveConv(p.db,c);return rows.length<writeBatch
 }
 private async prepare(p:Producer){
  while(true){
   const done=this.transaction(p,()=>{
    const j=this.active(p),r=j.recovery;if(!r||j.base===null)fail('unsafe_store')
    if(r.phase==='copy-scan'){
     const window=statement(p.db,`SELECT ${ordinalColumns} FROM conversations NOT INDEXED WHERE rowid>? ORDER BY rowid LIMIT 64`).all(r.ordinal)
     for(const row of window)validRow(row)
     const high=window.length?integer(window.at(-1)!.rowid,1):r.ordinal
     const row=statement(p.db,`SELECT ${columns(['id'],['rowid'])} FROM conversations NOT INDEXED WHERE rev=? AND rowid>? AND rowid<=? ORDER BY rowid LIMIT 1`).get(j.base,r.ordinal,high)
     if(row){
      safeRow(row);r.ordinal=integer(row.rowid,1);const old=this.conv(p.db,j.base,string(row.id,4096));if(!old||old.state!=='complete')fail('unsafe_store')
      if(this.conv(p.db,j.rev,old.id))fail('unsafe_store')
      this.saveConv(p.db,{...old,rev:j.rev,state:'finalizing',known:0,count:0,source_count:null,seen_count:0,next_pos:0,epoch:0})
      j.counts.conversations=increment(j.counts.conversations);r.phase='copy-messages';r.seq=0
     }else{
      r.ordinal=high
      if(window.length<64){r.phase='copy-facts';r.kind='failure';r.seq=0}
     }
    }else if(r.phase==='copy-messages'){
     const old=this.conversationAt(p.db,j.base,r.ordinal),c=this.conv(p.db,j.rev,old.id);if(!c)fail('unsafe_store')
     if(this.copyMessages(p,j,c,old,r,true)){r.phase='copy-scan';r.seq=0}
    }else if(r.phase==='copy-facts'){
     // No source producer can run before preparation completes. Old failed-copy
     // versions recorded only unacknowledged infrastructure facts at epoch1.
     if(j.checkpoint!==0||j.checkpoint_counts.conversations!==0||j.checkpoint_counts.messages!==0||j.checkpoint_counts.failures!==0||j.checkpoint_counts.missing!==0)fail('unsafe_store')
     const rows=statement(p.db,`SELECT ${recoveryFactColumns} FROM facts WHERE rev=? AND kind=? ORDER BY seq LIMIT ${writeBatch}`).all(j.rev,r.kind)
     const key=r.kind==='failure'?'failures':'missing'
     for(const row of rows){safeRow(row);if(integer(row.epoch)<=j.checkpoint||j.counts[key]===0)fail('unsafe_store');statement(p.db,'DELETE FROM facts WHERE rev=? AND kind=? AND seq=?').run(j.rev,r.kind,integer(row.seq,1));j.counts[key]--;r.seq=increment(r.seq)}
     if(rows.length<writeBatch){
      if(j.counts[key]!==0)fail('unsafe_store')
      if(r.kind==='failure')r.kind='missing'
      else{j.checkpoint_counts={...j.counts};j.recovery=null;this.save(p.db,j);return true}
     }
    }else fail('unsafe_store')
    if(r.phase!=='copy-facts')this.recordBudget({...j,counts:{...j.counts,failures:0,missing:0}});this.save(p.db,j);return false
   })
   if(done)return;await yieldTurn()
  }
 }
 private async endConversation(p:Producer,value:Extract<RecordInput,{type:'conversation-end'}>){
  const id=string(value.id,4096),semantics=value.semantics??'delta';if(!['delta','snapshot-retain','snapshot-import'].includes(semantics))fail('invalid_input')
  this.transaction(p,()=>{
   const j=this.active(p),c=this.conv(p.db,j.rev,id)
   if(!c||c.state!=='open'||c.epoch!==increment(j.checkpoint)||j.recovery)fail('invalid_state')
   c.state='finalizing';c.semantics=semantics
   if(semantics==='snapshot-import'){if(j.base!==null)fail('invalid_state');c.known=1;c.source_count=0}
   this.saveConv(p.db,c)
   j.recovery={phase:'finalizing',ordinal:this.ordinal(p.db,'conversations',j.rev,id),kind:'failure',seq:0};this.save(p.db,j)
  })
  while(true){
   const done=this.transaction(p,()=>{
    const j=this.active(p),r=j.recovery;if(!r||r.phase!=='finalizing')fail('unsafe_store')
    const c=this.conversationAt(p.db,j.rev,r.ordinal);if(c.state!=='finalizing'||c.semantics!==semantics)fail('invalid_state')
    // Anchor is stable because message writes UPDATE existing rows in place.
    let after:string|null=null
    if(r.seq){const row=statement(p.db,`SELECT ${recoveryMessageColumns} FROM messages WHERE rev=? AND conv=? AND rowid=?`).get(j.rev,id,r.seq);if(!row)fail('unsafe_store');safeRow(row);after=string(row.id,4096)}
    const rows=after===null?statement(p.db,`SELECT ${msgColumns} FROM messages WHERE rev=? AND conv=? ORDER BY id LIMIT ${writeBatch}`).all(j.rev,id):statement(p.db,`SELECT ${msgColumns} FROM messages WHERE rev=? AND conv=? AND id>? ORDER BY id LIMIT ${writeBatch}`).all(j.rev,id,after)
    for(const row of rows){
     const m=readMsg(row);r.seq=this.ordinal(p.db,'messages',j.rev,m.id,id)
     if(semantics==='snapshot-import'){
      if(m.seen===null||m.latest===null)fail('invalid_state')
      if(m.latest===1)c.source_count=increment(c.source_count!)
      m.grp=m.latest===1?0:1;m.pos=m.seen
     }else{
      if(m.seen!==null&&m.latest!==null)fail('invalid_state')
      m.latest=semantics==='snapshot-retain'?(m.seen===null?0:1):null
      if(semantics==='snapshot-retain'){m.grp=m.seen===null?1:0;if(m.seen!==null)m.pos=m.seen}else m.grp=0
     }
     this.saveMsg(p.db,m)
    }
    if(rows.length<writeBatch){c.state='complete';if(semantics!=='snapshot-import'){c.known=semantics==='snapshot-retain'?1:0;c.source_count=c.known?c.seen_count:null}j.recovery=null;this.saveConv(p.db,c);this.save(p.db,j);return true}
    this.saveConv(p.db,c);this.save(p.db,j);return false
   })
   if(done)break;await yieldTurn()
  }
 }
 private async recover(p:Producer){
  while(true){
   const done=this.transaction(p,()=>{
    const j=this.active(p),r=j.recovery;if(!r)fail('unsafe_store')
    if(r.phase==='scan'){
     // Bound physical index work, not just matching rows: a source can contain
     // arbitrarily many other revisions between this job's conversations.
     const window=statement(p.db,`SELECT ${ordinalColumns} FROM conversations NOT INDEXED WHERE rowid>? ORDER BY rowid LIMIT 64`).all(r.ordinal)
     for(const key of window)validRow(key)
     const high=window.length?integer(window.at(-1)!.rowid,1):r.ordinal
     const rows=statement(p.db,`SELECT ${recoveryConversationColumns} FROM conversations NOT INDEXED WHERE rev=? AND rowid>? AND rowid<=? ORDER BY rowid LIMIT 64`).all(j.rev,r.ordinal,high)
     for(const row of rows){safeRow(row);const ordinal=integer(row.rowid,1);string(row.id,4096);r.ordinal=ordinal;if(integer(row.epoch)>j.checkpoint){r.phase='messages';this.save(p.db,j);return false}}
     r.ordinal=high
     if(window.length<64){r.phase='facts';r.kind='failure';r.seq=0}
    }else if(r.phase==='messages'){
     const conversation=statement(p.db,`SELECT ${recoveryConversationColumns} FROM conversations WHERE rev=? AND rowid=?`).get(j.rev,r.ordinal)
     if(!conversation)fail('unsafe_store');safeRow(conversation);integer(conversation.rowid,1)
     const id=string(conversation.id,4096)
     // Delete remaining first keys. Progress is the deletion itself, committed
     // atomically with phase; retaining a giant redundant message ID is unnecessary.
     const rows=statement(p.db,`SELECT ${recoveryMessageColumns} FROM messages WHERE rev=? AND conv=? ORDER BY id LIMIT ${writeBatch}`).all(j.rev,id)
     for(const row of rows){safeRow(row);statement(p.db,'DELETE FROM messages WHERE rev=? AND conv=? AND id=?').run(j.rev,id,string(row.id,4096))}
     if(rows.length<writeBatch){
      const previous=j.base===null?undefined:this.conv(p.db,j.base,id)
      if(previous){this.saveConv(p.db,{...previous,rev:j.rev,state:'finalizing',known:0,count:0,source_count:null,seen_count:0,next_pos:0,epoch:increment(j.checkpoint)});r.phase='restore';r.seq=0}
      else{statement(p.db,'DELETE FROM conversations WHERE rev=? AND rowid=?').run(j.rev,r.ordinal);r.phase='scan'}
     }
     // Restoration UPDATEs this conversation in place until progress commits,
     // preserving r.ordinal while copying metadata/messages from the base.
    }else if(r.phase==='restore'){
     if(j.base===null)fail('unsafe_store');const c=this.conversationAt(p.db,j.rev,r.ordinal),old=this.conv(p.db,j.base,c.id);if(!old)fail('unsafe_store')
     if(this.copyMessages(p,j,c,old,r,false)){r.phase='scan';r.seq=0}
    }else if(r.phase==='facts'){
     const rows=statement(p.db,`SELECT ${recoveryFactColumns} FROM facts WHERE rev=? AND kind=? AND seq>? ORDER BY seq LIMIT ${writeBatch}`).all(j.rev,r.kind,r.seq)
     for(const row of rows){safeRow(row);const seq=integer(row.seq,1);if(integer(row.epoch)>j.checkpoint)statement(p.db,'DELETE FROM facts WHERE rev=? AND kind=? AND seq=?').run(j.rev,r.kind,seq);r.seq=seq}
     if(rows.length<writeBatch){if(r.kind==='failure'){r.kind='missing';r.seq=0}else{return true}}
    }
    else fail('unsafe_store')
    this.save(p.db,j);return false
   })
   if(done)return;await yieldTurn()
  }
 }
 private finalCheckpoint(db:DatabaseSync,j:Job):boolean {
  if(j.complete!=='complete')return false
  if(statement(db,"SELECT 1 AS present FROM conversations WHERE rev=? AND (state!='complete' OR epoch>?) LIMIT 1").get(j.rev,j.checkpoint))return false
  if(statement(db,'SELECT 1 AS present FROM facts WHERE rev=? AND epoch>? LIMIT 1').get(j.rev,j.checkpoint))return false
  return true
 }
 private async validatePublication(p:Producer,completeness:'complete'|'partial'){
  const original=this.active(p);let missingRaw=false
  for(const kind of ['failure','missing'] as const){
   let after=0,count=0
   while(true){
    const j=this.active(p)
    const rows=statement(p.db,`SELECT ${factColumns} FROM facts WHERE rev=? AND kind=? AND seq>? ORDER BY seq LIMIT 64`).all(j.rev,kind,after)
    for(const row of rows){safeRow(row);const seq=integer(row.seq,1);if(seq!==increment(count)||integer(row.epoch)>j.checkpoint)fail('unsafe_store');const f=object(parsed(row.data));if(typeof f.code!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(f.code))fail('unsafe_store');if(kind==='missing'){exactKeys(f,['code','capability']);if(!['history','raw','attachments'].includes(f.capability as string))fail('unsafe_store');missingRaw ||= f.capability==='raw'}else{exactKeys(f,['code','record']);string(f.record,4096,true)}count=seq;after=seq}
    if(rows.length<64){if(count!==j.counts[kind==='failure'?'failures':'missing'])fail('unsafe_store');break}
    await yieldTurn()
   }
  }
  const allowMissingRaw=completeness==='partial'&&(missingRaw||original.counts.failures>0)
  let after:string|null=null,conversationCount=0,messageCount=0
  while(true){
   const j=this.active(p)
   const rows=after===null?statement(p.db,`SELECT ${convColumns} FROM conversations WHERE rev=? ORDER BY id LIMIT 64`).all(j.rev):statement(p.db,`SELECT ${convColumns} FROM conversations WHERE rev=? AND id>? ORDER BY id LIMIT 64`).all(j.rev,after)
   for(const row of rows){
    const c=readConv(row);if(c.state!=='complete'||c.epoch>j.checkpoint)fail('invalid_state');if(c.raw)this.reference(p.scope,c.raw,'raw-json');else if(j.manifest.raw&&!allowMissingRaw)fail('invalid_state')
    let key:string|null=null,count=0
    while(true){
     this.active(p)
     const messages=key===null?statement(p.db,`SELECT ${msgColumns} FROM messages WHERE rev=? AND conv=? ORDER BY id LIMIT 64`).all(j.rev,c.id):statement(p.db,`SELECT ${msgColumns} FROM messages WHERE rev=? AND conv=? AND id>? ORDER BY id LIMIT 64`).all(j.rev,c.id,key)
     for(const value of messages){const m=readMsg(value);if(m.epoch>j.checkpoint)fail('invalid_state');this.reference(p.scope,m.content,'text');if(m.raw)this.reference(p.scope,m.raw,'raw-json');else if(j.manifest.raw&&!allowMissingRaw)fail('invalid_state');this.verifyAttachments(p.scope,m.attachments);count=increment(count);key=m.id}
     if(messages.length<64)break;await yieldTurn()
    }
    if(count!==c.count)fail('unsafe_store');conversationCount=increment(conversationCount);messageCount+=count;if(!Number.isSafeInteger(messageCount))fail('unsafe_store');after=c.id
    await yieldTurn()
   }
   if(rows.length<64){if(conversationCount!==j.counts.conversations||messageCount!==j.counts.messages)fail('unsafe_store');return}
   await yieldTurn()
  }
 }
 private cursor(key:string,binding:string,revision:number|null,position:unknown):string {
  const payload=Buffer.from(json({v:1,binding,revision,position})).toString('base64url')
  const signature=createHmac('sha256',Buffer.from(key,'hex')).update(payload).digest('base64url'),value=payload+'.'+signature
  if(Buffer.byteLength(value)>65536)fail('budget_exceeded');return value
 }
 private uncursor(value:unknown,key:string,binding:string,revision:number|null):unknown {
  try{
   const token=string(value,65536),parts=token.split('.');if(parts.length!==2||!/^[A-Za-z0-9_-]+$/.test(parts[0]!)||!/^[A-Za-z0-9_-]{43}$/.test(parts[1]!))fail('invalid_cursor')
   const expected=createHmac('sha256',Buffer.from(key,'hex')).update(parts[0]!).digest('base64url');if(!constant(parts[1]!,expected))fail('invalid_cursor')
   const r=object(JSON.parse(Buffer.from(parts[0]!,'base64url').toString()));exactKeys(r,['v','binding','revision','position'])
   if(r.v!==1||r.binding!==binding)fail('invalid_cursor')
   if(r.revision!==revision)fail('stale_cursor')
   return r.position
  }catch(e){if(e instanceof CatalogError&&e.code==='stale_cursor')throw e;fail('invalid_cursor')}
 }
 /** Check the resume grant before a producer reads its source. Resume checks it again under the lease. */
 checkResumeToken(input:ChunkScope,job:string,supplied:string,signal?:AbortSignal):void {
  let db:DatabaseSync|undefined
  try{
   const scope=this.scope(input);this.check(scope,signal)
   const storage=this.storage(scope),loc=storage.location(false)
   if(!loc)fail('job_not_found')
   db=storage.open(loc,false);if(!db)fail('job_not_found')
   const current=this.job({scope,storage,loc,db},job)
   if(!/^[A-Za-z0-9_-]{43}$/.test(supplied)||!constant(current.resume_hash,digest(supplied)))fail('invalid_token')
   loc.validate();this.check(scope,signal)
  }catch(error){bounded(error)}
  finally{try{db?.close()}catch{}}
 }
 /** Owner-only idempotent receipt for a publication bound to the same source snapshot. */
 publishedReceipt(input:ChunkScope,job:string,sourceFingerprint:string,adapterVersion:string):Receipt|null {
  let db:DatabaseSync|undefined
  try{
   const scope=this.scope(input);this.check(scope)
   string(sourceFingerprint,4096);string(adapterVersion,256)
   const storage=this.storage(scope),loc=storage.location(false)
   if(!loc)return null
   db=storage.open(loc,false);if(!db)return null
   const j=this.job({scope,storage,loc,db},job)
   if(!constant(j.fingerprint,sourceFingerprint)||!constant(j.adapter,adapterVersion))fail('source_conflict')
   const head=this.head(db)
   loc.validate();this.check(scope)
   return j.state==='published'&&head.revision===j.rev?this.receipt(j,null):null
  }catch(e){return bounded(e)}
  finally{try{db?.close()}catch{}}
 }
 /** Resolve only an attachment belonging to a message in the current published head. */
 async publishedAttachment(input:ChunkScope,conversation:string,message:string,index:number):Promise<{revision:number;attachment:ExistingAttachment}> {
  let db:DatabaseSync|undefined
  try{
   const scope=this.scope(input);this.check(scope);string(conversation,4096);string(message,4096)
   inputInteger(index,0,127)
   const storage=this.storage(scope),loc=storage.location(false)
   if(!loc)fail('record_not_found')
   db=storage.open(loc,false);if(!db)fail('record_not_found')
   db.exec('BEGIN')
   const head=this.head(db),revision=head.revision
   if(revision===null)fail('record_not_found')
   const cRow=statement(db,`SELECT ${convColumns} FROM conversations WHERE rev=? AND id=?`).get(revision,conversation)
   if(!cRow||readConv(cRow).state!=='complete')fail('record_not_found')
   const mRow=statement(db,`SELECT ${msgColumns} FROM messages WHERE rev=? AND conv=? AND id=?`).get(revision,conversation,message)
   if(!mRow)fail('record_not_found')
   const attachment=readMsg(mRow).attachments[index]
   if(!attachment)fail('record_not_found')
   this.check(scope);loc.validate()
   db.exec('COMMIT')
   return {revision,attachment}
  }catch(e){return bounded(e)}finally{try{db?.close()}catch{}}
 }
 async query<Q extends Query>(input:ChunkScope,query:Q):Promise<Replies[Q['type']]> {
  let db:DatabaseSync|undefined
  try{
   const scope=this.scope(input);this.check(scope);object(query)
   if(!['list','records','facts','status','text','raw','search'].includes(query.type))fail('invalid_input')
   const search=query.type==='search'?searchRequest(query):undefined
   const fragment=query.type==='text'||query.type==='raw'?fragmentRequest(query):undefined
   if(query.type==='records')string(query.conversation,4096)
   if(query.type==='facts'&&!['failure','missing'].includes(query.kind))fail('invalid_input')
   const limit=query.type==='status'||query.type==='text'||query.type==='raw'?20:inputInteger(query.limit??20,1,100),maxBytes=query.type==='status'?131072:inputInteger(query.maxBytes??131072,1,262144)
   const empty=()=>{if(query.type==='status'||query.type==='facts')fail('job_not_found');if(fragment){if(query.cursor!==undefined)fail('invalid_cursor');fail('record_not_found')}if(query.cursor!==undefined)fail('invalid_cursor');const page={revision:null,items:[],nextCursor:null,...(search?{scannedBytes:0,scannedRecords:0}:{})};if(Buffer.byteLength(json(page))>maxBytes)fail('budget_exceeded');return page as unknown as Replies[Q['type']]}
   const storage=this.storage(scope),loc=storage.location(false)
   if(!loc){if(query.type==='list'||query.type==='records'||fragment||search){return empty()}fail('job_not_found')}
   db=storage.open(loc,false)
   if(!db){if(query.type==='list'||query.type==='records'||fragment||search){return empty()}fail('job_not_found')}
   if(fragment||search){
    const connection=db,head=this.head(connection),revision=head.revision
    if(revision===null)return empty()
    const check=()=>{this.check(scope);loc.validate();if(this.head(connection).revision!==revision)fail('stale_cursor')}
    const decodeConversation=(row:Row|undefined)=>{if(!row)return;validRow(row);const {rowid,...metadata}=row,c=readConv(metadata);if(c.state!=='complete')fail('unsafe_store');return {ordinal:integer(rowid,1),id:c.id,raw:c.raw}}
    const decodeMessage=(row:Row|undefined)=>{if(!row)return;validRow(row);const {rowid,...metadata}=row,m=readMsg(metadata);return {ordinal:integer(rowid,1),id:m.id,content:m.content,raw:m.raw,grp:m.grp,pos:m.pos,latest:m.latest}}
    const ccols=columns(convText,['rowid','rev','known','count','source_count','seen_count','next_pos','epoch'],['raw','semantics','source_count']),mcols=columns(msgText,['rowid','rev','grp','pos','seen','latest','epoch'],['stamp','raw','seen','latest'])
    const context:CatalogSearchContext={scope,revision,chunks:this.options.chunks,check,
     snapshot:<T>(read:()=>T):T=>{check();connection.exec('BEGIN');try{const result=read();connection.exec('COMMIT');check();return result}catch(e){try{connection.exec('ROLLBACK')}catch{}throw e}},
     conversation:(id)=>decodeConversation(statement(connection,`SELECT ${ccols} FROM conversations WHERE rev=? AND id=?`).get(revision,id)),
     message:(conversation,id)=>decodeMessage(statement(connection,`SELECT ${mcols} FROM messages WHERE rev=? AND conv=? AND id=?`).get(revision,conversation,id)),
     conversationAnchor:(ordinal)=>decodeConversation(statement(connection,`SELECT ${ccols} FROM conversations WHERE rowid=? AND rev=?`).get(ordinal,revision)),
     nextConversation:(after)=>decodeConversation(after===null?statement(connection,`SELECT ${ccols} FROM conversations WHERE rev=? ORDER BY id LIMIT 1`).get(revision):statement(connection,`SELECT ${ccols} FROM conversations WHERE rev=? AND id>? ORDER BY id LIMIT 1`).get(revision,after)),
     messageAnchor:(conversation,ordinal)=>decodeMessage(statement(connection,`SELECT ${mcols} FROM messages WHERE rowid=? AND rev=? AND conv=?`).get(ordinal,revision,conversation)),
     nextMessage:(conversation,after)=>decodeMessage(after===null?statement(connection,`SELECT ${mcols} FROM messages WHERE rev=? AND conv=? ORDER BY grp,pos,id LIMIT 1`).get(revision,conversation):statement(connection,`SELECT ${mcols} FROM messages WHERE rev=? AND conv=? AND (grp,pos,id)>(?,?,?) ORDER BY grp,pos,id LIMIT 1`).get(revision,conversation,after.grp,after.pos,after.id)),
     cursor:(binding,position)=>this.cursor(head.key,binding,revision,position),
     uncursor:(value,binding)=>this.uncursor(value,head.key,binding,revision),
     binding:(request)=>digest(json({principal:scope.principal,project:scope.project,source:scope.source,request})),
    }
    return await (search?searchPublished(context,search):readPublishedFragment(context,fragment!)) as Replies[Q['type']]
   }
   if(query.type==='text'||query.type==='raw'||query.type==='search')fail('invalid_input')
   db.exec('BEGIN')
   const s:Session={scope,storage,loc,db};const head=this.head(db)
   if(query.type==='status')return status(this.job(s,query.job)) as Replies[Q['type']]
   let j:Job|undefined,revision=head.revision
   if(query.type==='facts'){j=this.job(s,query.job);revision=j.rev}
   const binding=digest(json({principal:scope.principal,project:scope.project,source:scope.source,type:query.type,conversation:query.type==='records'?query.conversation:null,job:query.type==='facts'?query.job:null,kind:query.type==='facts'?query.kind:null,version:j?digest(json({counts:j.counts,checkpoint:j.checkpoint,control:j.control,state:j.state})):null,limit,maxBytes}))
   let position:unknown=null
   if(query.cursor!==undefined)position=this.uncursor(query.cursor,head.key,binding,revision)
   if(position!==null){
    try{
     const p=object(position)
     if(query.type==='list'){exactKeys(p,['id']);string(p.id,4096)}
     else if(query.type==='records'){exactKeys(p,['id','grp','pos']);string(p.id,4096);if(integer(p.grp)>1)fail('invalid_cursor');integer(p.pos)}
     else{exactKeys(p,['seq']);integer(p.seq,1)}
    }catch{fail('invalid_cursor')}
   }
   const next=(after:unknown):{item:Conversation|Message|Fact;position:unknown}|null=>{
    this.check(scope);loc.validate()
    if(revision===null)return null
    const p=after as Record<string,SQLInputValue>|null
    if(query.type==='list'){
     const row=p?statement(db!,`SELECT ${convColumns} FROM conversations WHERE rev=? AND id>? ORDER BY id LIMIT 1`).get(revision,p.id!):statement(db!,`SELECT ${convColumns} FROM conversations WHERE rev=? ORDER BY id LIMIT 1`).get(revision)
     if(!row)return null;const c=readConv(row);if(c.state!=='complete')fail('unsafe_store')
     return {item:{id:c.id,title:c.title,...(c.raw?{raw:c.raw}:{}),messageCount:c.count,...(c.known?{sourceMessageCount:c.source_count!,retainedMessageCount:c.count-c.source_count!}:{})},position:{id:c.id}}
    }
    if(query.type==='records'){
     const row=p?statement(db!,`SELECT ${msgColumns} FROM messages WHERE rev=? AND conv=? AND (grp,pos,id)>(?,?,?) ORDER BY grp,pos,id LIMIT 1`).get(revision,query.conversation,p.grp!,p.pos!,p.id!):statement(db!,`SELECT ${msgColumns} FROM messages WHERE rev=? AND conv=? ORDER BY grp,pos,id LIMIT 1`).get(revision,query.conversation)
     if(!row)return null;const m=readMsg(row)
     return {item:{id:m.id,role:m.role,timestamp:m.stamp,content:m.content,...(m.raw?{raw:m.raw}:{}),attachments:m.attachments,...(m.latest===null?{}:{inLatestSource:m.latest===1})},position:{id:m.id,grp:m.grp,pos:m.pos}}
    }
    const row=statement(db!,`SELECT ${factColumns} FROM facts WHERE rev=? AND kind=? AND seq>? ORDER BY seq LIMIT 1`).get(revision,query.kind,p?.seq??0)
    if(!row)return null;safeRow(row);const seq=integer(row.seq,1),f=object(parsed(row.data));let item:Fact
    try{const code=string(f.code,128);if(!/^[A-Za-z0-9_.:-]+$/.test(code))fail('unsafe_store');if(query.kind==='failure'){exactKeys(f,['code','record']);item={code,record:string(f.record,4096,true)}}else{exactKeys(f,['code','capability']);if(!['history','raw','attachments'].includes(f.capability as string))fail('unsafe_store');item={code,capability:f.capability as string}}}catch{fail('unsafe_store')}
    return{item,position:{seq}}
   }
   const result:Page<Conversation|Message|Fact>={revision,items:[],nextCursor:null},items:(Conversation|Message|Fact)[]=[]
   result.items=items
   let current=next(position)
   while(current&&items.length<limit){
    const following=next(current.position),cursor=following?this.cursor(head.key,binding,revision,current.position):null
    const candidate={revision,items:[...items,current.item],nextCursor:cursor}
    if(Buffer.byteLength(json(candidate))>maxBytes){if(!items.length)fail('budget_exceeded');result.nextCursor=this.cursor(head.key,binding,revision,position);break}
    items.push(current.item);position=current.position;result.nextCursor=cursor;current=following
   }
   if(Buffer.byteLength(json(result))>maxBytes)fail('budget_exceeded')
   this.check(scope);loc.validate();if(query.type!=='facts'&&this.head(db).revision!==revision)fail('stale_cursor')
   return result as Replies[Q['type']]
  }catch(e){return bounded(e)}finally{try{db?.close()}catch{}}
 }
}
