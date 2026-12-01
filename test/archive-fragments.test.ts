import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash,createHmac} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {ArchiveCatalog,type RecordInput} from '../src/archive/catalog.ts'
import {ArchiveChunkStore} from '../src/archive/chunk-store.ts'
const scope={principal:'owner',project:'project',source:'source'}
function location(root:string){const h=(s:string)=>createHash('sha256').update(s).digest('hex');return join(root,h(scope.project),h(scope.source),'v2')}
async function fixture(text='A\ud800B😀tail'){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'archive-fragment-'))),chunks=new ArchiveChunkStore(root,{authorize:()=>true}),catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks})
 const body=await chunks.putText(scope,(async function*(){yield text})()),raw=await chunks.putRaw(scope,(async function*(){yield {kind:'string-start'} as const;yield {kind:'string-chunk',value:'中😀\\"\n'} as const;yield {kind:'string-end'} as const})())
 return {root,chunks,catalog,body,raw}
}
async function publish(f:Awaited<ReturnType<typeof fixture>>,conversation='c',message='m'){
 const j=await f.catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'start',manifest:{history:true,raw:true,attachments:false}})
 await f.catalog.stage(scope,j.job,(async function*():AsyncGenerator<RecordInput>{yield {type:'conversation',id:conversation,title:'Chat',raw:f.raw.id};yield {type:'message',conversation,id:message,role:'user',timestamp:null,content:f.body.id,raw:f.raw.id};yield {type:'conversation-end',id:conversation,semantics:'snapshot-retain'};yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}})())
 await f.catalog.command(scope,{type:'publish',job:j.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true});return j
}
test('real published text fragments concatenate exact UTF16 and shared principals can read',async t=>{
 const f=await fixture();t.after(()=>rmSync(f.root,{recursive:true,force:true}));await publish(f)
 let cursor:string|undefined,out='';do{const page=await f.catalog.query({...scope,principal:'reader'},{type:'text',conversation:'c',message:'m',maxCodeUnits:1,...(cursor?{cursor}:{})});out+=page.content;cursor=page.nextCursor??undefined}while(cursor)
 assert.equal(out,'A\ud800B😀tail')
})
test('forged chunk numeric TEXT/BLOB cells are rejected before StatementSync transfer',async t=>{
 const f=await fixture();t.after(()=>rmSync(f.root,{recursive:true,force:true}));const db=new DatabaseSync(join(location(f.root),'chunks.sqlite')),proto=Object.getPrototypeOf(db.prepare('SELECT 1')),get=proto.get
 let max=0,monitor=false
 proto.get=function(this:unknown,...args:unknown[]){const row=Reflect.apply(get,this,args) as Record<string,unknown>|undefined;if(monitor&&row)for(const v of Object.values(row))if(typeof v==='string'||v instanceof Uint8Array)max=Math.max(max,typeof v==='string'?Buffer.byteLength(v):v.byteLength);return row}
 try{
  for(const field of ['bytes','count'])for(const payload of ['X'.repeat(4*1024**2),Buffer.alloc(4*1024**2,0x58)]){
   const old=db.prepare(`SELECT ${field} AS v FROM blobs WHERE id=?`).get(f.body.id)!.v;db.prepare(`UPDATE blobs SET ${field}=? WHERE id=?`).run(payload,f.body.id);db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
   monitor=true;try{assert.throws(()=>f.chunks.stat(scope,f.body.id),{code:'unsafe_store'})}finally{monitor=false;db.prepare(`UPDATE blobs SET ${field}=? WHERE id=?`).run(old,f.body.id);db.exec('PRAGMA wal_checkpoint(TRUNCATE)')}
  }
 }finally{proto.get=get;db.close()}
 console.log('CHUNK_TRANSFER_EVIDENCE',JSON.stringify({forgedBytes:4*1024**2,maxTransferredCellBytes:max}));assert.ok(max<65536)
})

test('raw conversation/message fragments preserve bytes, offsets and exact base64 continuation',async t=>{
 const f=await fixture();t.after(()=>rmSync(f.root,{recursive:true,force:true}));await publish(f)
 const original=f.chunks.readRaw(scope,f.raw.id).bytes
 for(const message of [undefined,'m']){
  let cursor:string|undefined,offset=0;const hash=createHash('sha256')
  do{const page=await f.catalog.query(scope,{type:'raw',conversation:'c',...(message?{message}:{}),maxDataBytes:1,...(cursor?{cursor}:{})});assert.equal(page.encoding,'base64');assert.equal(page.offsetBytes,offset);assert.equal(page.totalBytes,original.length);const bytes=Buffer.from(page.data,'base64');assert.equal(bytes.length,1);assert.equal(bytes[0],original[offset]);hash.update(bytes);offset+=bytes.length;cursor=page.nextCursor??undefined}while(cursor)
  assert.equal(offset,original.length);assert.equal(hash.digest('hex'),f.raw.sha256)
 }
})
test('published selectors exclude private job bodies and distinguish missing records/raw',async t=>{
 const f=await fixture();t.after(()=>rmSync(f.root,{recursive:true,force:true}));const j=await f.catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'start',manifest:{history:true,raw:false,attachments:false}})
 await f.catalog.stage(scope,j.job,(async function*():AsyncGenerator<RecordInput>{yield {type:'conversation',id:'private',title:'private'};yield {type:'message',conversation:'private',id:'m',role:'user',timestamp:null,content:f.body.id};yield {type:'conversation-end',id:'private'};yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}})())
 await assert.rejects(f.catalog.query({...scope,principal:'reader'},{type:'text',conversation:'private',message:'m'}),{code:'record_not_found'})
 await assert.rejects(f.catalog.query(scope,{type:'text',conversation:'private',message:f.body.id}),{code:'record_not_found'})
 await f.catalog.command(scope,{type:'publish',job:j.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
 await assert.rejects(f.catalog.query(scope,{type:'raw',conversation:'private'}),{code:'raw_unavailable'})
 await assert.rejects(f.catalog.query(scope,{type:'raw',conversation:'private',message:'m'}),{code:'raw_unavailable'})
 await assert.rejects(f.catalog.query(scope,{type:'text',conversation:'private',message:'absent'}),{code:'record_not_found'})
 await assert.rejects(f.catalog.query({...scope,source:'other'},{type:'text',conversation:'private',message:'m'}),{code:'record_not_found'})
})
test('requests and empty response budgets are validated without a source or published head',async t=>{
 const f=await fixture('');t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 await assert.rejects(f.catalog.query(scope,{type:'text',conversation:'c',message:'m',maxCodeUnits:0}),{code:'invalid_input'})
 await assert.rejects(f.catalog.query(scope,{type:'raw',conversation:'c',maxDataBytes:65537}),{code:'invalid_input'})
 await assert.rejects(f.catalog.query(scope,{type:'text',conversation:'c',message:'m',maxBytes:262145}),{code:'invalid_input'})
 await assert.rejects(f.catalog.query(scope,{type:'raw',conversation:'c',cursor:'not-authenticated'}),{code:'invalid_cursor'})
 await publish(f)
 const empty=await f.catalog.query(scope,{type:'text',conversation:'c',message:'m'}),bytes=Buffer.byteLength(JSON.stringify(empty))
 assert.equal(empty.content,'');assert.equal(empty.totalCodeUnits,0);assert.equal(empty.nextCursor,null)
 assert.deepEqual(await f.catalog.query(scope,{type:'text',conversation:'c',message:'m',maxBytes:bytes}),empty)
 await assert.rejects(f.catalog.query(scope,{type:'text',conversation:'c',message:'m',maxBytes:bytes-1}),{code:'budget_exceeded'})
})
test('fragment byte fitting advances exact units without losing escapes or split pairs',async t=>{
 const text='"\\\n\x00\ud800😀'.repeat(100),f=await fixture(text);t.after(()=>rmSync(f.root,{recursive:true,force:true}));await publish(f)
 let cursor:string|undefined,out='',offset=0,pages=0
 do{const page=await f.catalog.query(scope,{type:'text',conversation:'c',message:'m',maxBytes:420,maxCodeUnits:32768,...(cursor?{cursor}:{})});assert.ok(Buffer.byteLength(JSON.stringify(page))<=420);assert.equal(page.offsetCodeUnits,offset);assert.ok(page.content.length>0);out+=page.content;offset+=page.content.length;cursor=page.nextCursor??undefined;pages++}while(cursor)
 assert.equal(out,text);assert.ok(pages>1)
 await assert.rejects(f.catalog.query(scope,{type:'text',conversation:'c',message:'m',maxBytes:1}),{code:'budget_exceeded'})
 let rawCursor:string|undefined,rawOffset=0;const hash=createHash('sha256')
 do{const page=await f.catalog.query(scope,{type:'raw',conversation:'c',maxBytes:420,maxDataBytes:65536,...(rawCursor?{cursor:rawCursor}:{})});assert.ok(Buffer.byteLength(JSON.stringify(page))<=420);assert.equal(page.offsetBytes,rawOffset);const bytes=Buffer.from(page.data,'base64');assert.ok(bytes.length>0);hash.update(bytes);rawOffset+=bytes.length;rawCursor=page.nextCursor??undefined}while(rawCursor)
 assert.equal(hash.digest('hex'),f.raw.sha256)
})
test('signed numeric cursor binds scope, selectors, operation, effective limits and current revision',async t=>{
 const f=await fixture('many units');t.after(()=>rmSync(f.root,{recursive:true,force:true}));await publish(f)
 const request={type:'text' as const,conversation:'c',message:'m',maxCodeUnits:1},first=await f.catalog.query(scope,request),cursor=first.nextCursor!
 const payload=JSON.parse(Buffer.from(cursor.split('.')[0]!,'base64url').toString());assert.deepEqual(payload.position.slice(0,3),[1,1,1]);assert.equal(payload.position[3],1);assert.ok(cursor.length<1024);assert.ok(!cursor.includes('many'))
 for(const changed of [{...request,maxCodeUnits:2},{...request,maxBytes:131071},{type:'raw' as const,conversation:'c',message:'m',maxDataBytes:1},{...request,message:'other'}])await assert.rejects(f.catalog.query(scope,{...changed,cursor}),{code:changed.message==='other'?'record_not_found':'invalid_cursor'})
 await assert.rejects(f.catalog.query({...scope,principal:'other'},{...request,cursor}),{code:'invalid_cursor'})
 await assert.rejects(f.catalog.query(scope,{...request,cursor:cursor.slice(0,-1)+(cursor.endsWith('A')?'B':'A')}),{code:'invalid_cursor'})
 const job=await f.catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'start',manifest:{history:true,raw:false,attachments:false}}),receipt=await f.catalog.command(scope,{type:'resume-token',job:job.job})
 await f.catalog.command(scope,{type:'resume',job:job.job,token:receipt.resume!,sourceFingerprint:'fp',adapterVersion:'v1'})
 await f.catalog.stage(scope,job.job,(async function*():AsyncGenerator<RecordInput>{yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}})());await f.catalog.command(scope,{type:'publish',job:job.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
 await assert.rejects(f.catalog.query(scope,{...request,cursor}),{code:'stale_cursor'})
})
test('escaped maximum selector IDs are bound by digest, not duplicated into progress',async t=>{
 const f=await fixture('ab');t.after(()=>rmSync(f.root,{recursive:true,force:true}));const conversation='\x01'.repeat(4096),message='\x02'.repeat(4096);await publish(f,conversation,message)
 const first=await f.catalog.query(scope,{type:'text',conversation,message,maxCodeUnits:1});assert.equal(first.content,'a');assert.ok(first.nextCursor!.length<1024)
 const last=await f.catalog.query(scope,{type:'text',conversation,message,maxCodeUnits:1,cursor:first.nextCursor!});assert.equal(last.content,'b');assert.equal(last.nextCursor,null)
})
test('revocation and fresh-head changes after a body read reject rather than return mixed results',async t=>{
 for(const mode of ['revoke','publish'] as const){
  const f=await fixture('body');t.after(()=>rmSync(f.root,{recursive:true,force:true}));await publish(f)
  let allowed=true;const catalog=new ArchiveCatalog(f.root,{authorize:()=>allowed,chunks:f.chunks}),read=f.chunks.readText.bind(f.chunks)
  f.chunks.readText=(s,id,request)=>{const result=read(s,id,request);if(mode==='revoke')allowed=false;else{const db=new DatabaseSync(join(location(f.root),'catalog.sqlite'));db.exec('UPDATE head SET revision=revision+1');db.close()}return result}
  await assert.rejects(catalog.query(scope,{type:'text',conversation:'c',message:'m'}),{code:mode==='revoke'?'forbidden':'stale_cursor'})
 }
})
test('read errors, unsafe body kinds and cross-source refs fail visibly',async t=>{
 for(const mode of ['kind','source','unsealed','corrupt'] as const){
  const f=await fixture();t.after(()=>rmSync(f.root,{recursive:true,force:true}));await publish(f)
  if(mode==='corrupt'){const db=new DatabaseSync(join(location(f.root),'chunks.sqlite'));db.prepare('UPDATE chunks SET data=? WHERE blob=?').run(Buffer.from('broken'),f.body.id);db.close()}
  else if(mode==='unsealed'){const db=new DatabaseSync(join(location(f.root),'chunks.sqlite'));db.prepare("UPDATE blobs SET status='staging' WHERE id=?").run(f.body.id);db.close()}
  else{const ref=mode==='kind'?f.raw:await f.chunks.putText({...scope,source:'other'},(async function*(){yield 'other'})());const db=new DatabaseSync(join(location(f.root),'catalog.sqlite'));db.prepare('UPDATE messages SET content=?').run(ref.id);db.close()}
  await assert.rejects(f.catalog.query(scope,{type:'text',conversation:'c',message:'m'}),{code:mode==='corrupt'?'unsafe_store':'invalid_reference'})
 }
})


test('authenticated impossible range cursors reject and maximum safe numeric payload stays small',async t=>{
 const f=await fixture('abc');t.after(()=>rmSync(f.root,{recursive:true,force:true}));await publish(f)
 const q={type:'text' as const,conversation:'c',message:'m',maxCodeUnits:1},first=await f.catalog.query(scope,q),payload=JSON.parse(Buffer.from(first.nextCursor!.split('.')[0]!,'base64url').toString())
 const db=new DatabaseSync(join(location(f.root),'catalog.sqlite')),key=db.prepare('SELECT cursor_key FROM head').get()!.cursor_key as string;db.close()
 const sign=(value:unknown)=>{const p=Buffer.from(JSON.stringify(value)).toString('base64url');return p+'.'+createHmac('sha256',Buffer.from(key,'hex')).update(p).digest('base64url')}
 for(const position of [[1,1,1,0],[1,1,1,3],[1,1,1,4],[1,1,2,1],[1,2,1,1],[1,1,1,-1],[1,1,1,0.5],[1,1,1,'1'],[2,1,1,1],[1,1,1,1,1]])await assert.rejects(f.catalog.query(scope,{...q,cursor:sign({...payload,position})}),{code:'invalid_cursor'})
 const maximum=sign({...payload,revision:Number.MAX_SAFE_INTEGER,position:[1,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER]});assert.ok(Buffer.byteLength(maximum)<1024);console.log('FRAGMENT_CURSOR_EVIDENCE',JSON.stringify({maximumSafeNumericTokenBytes:Buffer.byteLength(maximum)}))
})

test('body I/O occurs after selector COMMIT and real publication during the yield rejects old snapshot',async t=>{
 const f=await fixture();t.after(()=>rmSync(f.root,{recursive:true,force:true}));await publish(f)
 const j=await f.catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'start',manifest:{history:true,raw:false,attachments:false}}),token=await f.catalog.command(scope,{type:'resume-token',job:j.job})
 await f.catalog.command(scope,{type:'resume',job:j.job,token:token.resume!,sourceFingerprint:'fp',adapterVersion:'v1'})
 await f.catalog.stage(scope,j.job,(async function*():AsyncGenerator<RecordInput>{yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}})())
 const proto=DatabaseSync.prototype,exec=proto.exec,read=f.chunks.readText.bind(f.chunks);let transaction=false,publishing:ReturnType<ArchiveCatalog['command']>|undefined
 proto.exec=function(sql:string){if(sql==='BEGIN')transaction=true;if(sql==='COMMIT'||sql==='ROLLBACK')transaction=false;return Reflect.apply(exec,this,[sql])}
 f.chunks.readText=(s,id,request)=>{assert.equal(transaction,false,'no catalog read snapshot spans body I/O');const result=read(s,id,request);publishing=f.catalog.command(scope,{type:'publish',job:j.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true});return result}
 try{await assert.rejects(f.catalog.query(scope,{type:'text',conversation:'c',message:'m'}),{code:'stale_cursor'});await publishing}finally{proto.exec=exec}
})

test('stored chunk kind/hash/data types and sizes are bounded before transfer',async t=>{
 const f=await fixture();t.after(()=>rmSync(f.root,{recursive:true,force:true}));const db=new DatabaseSync(join(location(f.root),'chunks.sqlite')),proto=Object.getPrototypeOf(db.prepare('SELECT 1')),get=proto.get
 let max=0,monitor=false
 proto.get=function(this:unknown,...args:unknown[]){const row=Reflect.apply(get,this,args) as Record<string,unknown>|undefined;if(monitor&&row)for(const v of Object.values(row))if(typeof v==='string'||v instanceof Uint8Array)max=Math.max(max,typeof v==='string'?Buffer.byteLength(v):v.byteLength);return row}
 try{
  for(const table of ['blobs','chunks'])for(const field of table==='blobs'?['kind','sha256','tokenSha256']:['data','sha256'])for(const payload of ['中'.repeat(65536),Buffer.alloc(4*1024**2,0x58)]){
   const where=table==='blobs'?'id':'blob',old=db.prepare(`SELECT ${field} AS v FROM ${table} WHERE ${where}=?`).get(f.body.id)!.v
   db.exec('PRAGMA ignore_check_constraints=ON');db.prepare(`UPDATE ${table} SET ${field}=? WHERE ${where}=?`).run(payload,f.body.id);db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
   monitor=true;try{assert.throws(()=>f.chunks.readText(scope,f.body.id),{code:'unsafe_store'})}finally{monitor=false;db.prepare(`UPDATE ${table} SET ${field}=? WHERE ${where}=?`).run(old,f.body.id);db.exec('PRAGMA wal_checkpoint(TRUNCATE)')}
  }
 }finally{proto.get=get;db.close()}
 assert.ok(max<=65536);console.log('CHUNK_RANGE_TRANSFER_EVIDENCE',JSON.stringify({maxTransferredCellBytes:max}))
})

test('a leading surrogate pair can fit when its lone high surrogate cannot',async t=>{
 for(const quotes of [10,1000]){
  const text='😀'+'"'.repeat(quotes),f=await fixture(text);t.after(()=>rmSync(f.root,{recursive:true,force:true}));await publish(f)
  const pair=await f.catalog.query(scope,{type:'text',conversation:'c',message:'m',maxCodeUnits:2}),maxBytes=Buffer.byteLength(JSON.stringify(pair))
  assert.equal(pair.content,'😀');const maxCodeUnits=quotes===10?3:32768
  const first=await f.catalog.query(scope,{type:'text',conversation:'c',message:'m',maxCodeUnits,maxBytes});assert.equal(first.content,'😀');assert.equal(Buffer.byteLength(JSON.stringify(first)),maxBytes)
  await assert.rejects(f.catalog.query(scope,{type:'text',conversation:'c',message:'m',maxCodeUnits:1,maxBytes}),{code:'budget_exceeded'})
  await assert.rejects(f.catalog.query(scope,{type:'text',conversation:'c',message:'m',maxCodeUnits,maxBytes:maxBytes-1}),{code:'budget_exceeded'})
  if(quotes===10){let out=first.content,offset=2,cursor=first.nextCursor??undefined
   while(cursor){const page=await f.catalog.query(scope,{type:'text',conversation:'c',message:'m',maxCodeUnits,maxBytes,cursor});assert.equal(page.offsetCodeUnits,offset);assert.ok(page.content.length>0);assert.ok(Buffer.byteLength(JSON.stringify(page))<=maxBytes);out+=page.content;offset+=page.content.length;cursor=page.nextCursor??undefined}
   assert.equal(out,text);assert.equal(offset,text.length)
  }
 }
})
