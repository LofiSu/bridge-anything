import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, chmodSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ArchiveChunkStore } from '../src/archive/chunk-store.ts'
import { parseJsonStream } from '../src/archive/json-stream.ts'
const scope = { principal: 'owner', project: 'project', source: 'source' }
function root() { const p = mkdtempSync(join(tmpdir(), 'chunks-')); chmodSync(p, 0o700); return realpathSync(p) }
async function* text(...s: string[]) { yield* s }
function raw(s: string) { return parseJsonStream((async function* () { yield Buffer.from(s) })()) }
test('persists exact UTF16 and raw clean JSON across reopen', async () => {
 const p = root(); const store = new ArchiveChunkStore(p, { authorize: () => true })
 const t = await store.putText(scope, text('a\ud800', '\udc00\udfff')); const r = await store.putRaw(scope, raw('{"token":"secret","text":"literal token secret","n":1e+02}'))
 const reopened = new ArchiveChunkStore(p, { authorize: () => true })
 assert.equal(reopened.readText(scope,t.id).content, 'a\ud800\udc00\udfff')
 assert.equal(Buffer.from(reopened.readRaw(scope,r.id).bytes).toString(), '{"token":"[REDACTED]","text":"literal token secret","n":1e+02}')
 assert.throws(() => reopened.stat({...scope,source:'other'}, t.id))
})
test('denies revoked grants, rejects malformed and oversized input', async () => {
 const p = root(); let allowed = true; const store = new ArchiveChunkStore(p,{authorize:()=>allowed,maxBlobBytes:20})
 await assert.rejects(store.putRaw(scope,raw('{"x":')))
 await assert.rejects(store.putText(scope,text('x'.repeat(16385))))
 await assert.rejects(store.putText(scope,text('x'.repeat(11))))
 const ref = await store.putText(scope,text('ok')); allowed = false
 assert.throws(()=>store.stat(scope,ref.id), {code:'forbidden'})
})
test('token identity ignores string chunk and surrogate boundaries', async () => {
 const store = new ArchiveChunkStore(root(),{authorize:()=>true})
 const a = await store.putRaw(scope,(async function*(){yield {kind:'string-start'} as const;yield {kind:'string-chunk',value:'\ud83d\ude00'} as const;yield {kind:'string-end'} as const})())
 const b = await store.putRaw(scope,(async function*(){yield {kind:'string-start'} as const;yield {kind:'string-chunk',value:'\ud83d'} as const;yield {kind:'string-chunk',value:'\ude00'} as const;yield {kind:'string-end'} as const})())
 assert.equal(a.tokenSha256,b.tokenSha256)
})

import { readdirSync, readFileSync, writeFileSync, symlinkSync, linkSync, unlinkSync, mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { fork, spawnSync } from 'node:child_process'
function location(p:string){return join(p,createHash('sha256').update(scope.project).digest('hex'),createHash('sha256').update(scope.source).digest('hex'),'v2')}
test('range reads verify chunks and enforce units, EOF and limits',async()=>{
 const p=root(),store=new ArchiveChunkStore(p,{authorize:()=>true});const content='a'.repeat(16383)+'\ud83d\ude00'+'b'.repeat(16383)
 const ref=await store.putText(scope,text(content.slice(0,16384),content.slice(16384)))
 assert.equal(store.readText(scope,ref.id,{offsetCodeUnits:16383,maxCodeUnits:2}).content,'😀')
 assert.equal(store.readText(scope,ref.id,{offsetCodeUnits:ref.codeUnits}).nextOffsetCodeUnits,null)
 for(const request of [{maxCodeUnits:0},{maxCodeUnits:32769},{offsetCodeUnits:NaN},{offsetCodeUnits:ref.codeUnits!+1}])assert.throws(()=>store.readText(scope,ref.id,request),{code:'invalid_input'})
 const db=new DatabaseSync(join(location(p),'chunks.sqlite'));db.prepare('UPDATE chunks SET data=? WHERE blob=? AND ordinal=0').run(Buffer.alloc(65536),ref.id);db.close()
 assert.throws(()=>store.readText(scope,ref.id),{code:'unsafe_store'})
})
test('unknown existing formats remain byte identical and v1 stays untouched',async()=>{
 const p=root(),store=new ArchiveChunkStore(p,{authorize:()=>true});writeFileSync(join(p,'archive.json'),'v1 unchanged')
 const ref=await store.putText(scope,text('old'));const path=join(location(p),'chunks.sqlite');const db=new DatabaseSync(path);db.exec('PRAGMA user_version=99');db.close();const before=readFileSync(path)
 assert.throws(()=>store.stat(scope,ref.id),{code:'unsafe_store'});await assert.rejects(store.putText(scope,text('new')),{code:'unsafe_store'})
 assert.deepEqual(readFileSync(path),before);assert.equal(readFileSync(join(p,'archive.json'),'utf8'),'v1 unchanged')
})
test('unsafe file, sidecar and directory matrix fails without repairing entries',async()=>{
 for(const suffix of ['', '-wal','-shm','-journal','.chunk-writer'])for(const unsafe of ['symlink','dangling','hardlink','mode']){
  const p=root(),store=new ArchiveChunkStore(p,{authorize:()=>true});const ref=await store.putText(scope,text('old'));const dir=location(p),path=suffix==='.chunk-writer'?join(dir,suffix):join(dir,'chunks.sqlite'+suffix),target=join(p,'target')
  writeFileSync(target,'synthetic',{mode:0o600});try{unlinkSync(path)}catch{}
  if(unsafe==='symlink'||unsafe==='dangling')symlinkSync(unsafe==='dangling'?join(p,'absent'):target,path)
  else if(unsafe==='hardlink')linkSync(target,path)
  else writeFileSync(path,'synthetic',{mode:0o644})
  assert.throws(()=>store.stat(scope,ref.id),{code:'unsafe_store'},suffix+unsafe)
  await assert.rejects(store.putText(scope,text('new')),{code:'unsafe_store'})
  assert.equal(readFileSync(target,'utf8'),'synthetic')
 }
 for(const level of [0,1,2,3]){
  const p=root(),store=new ArchiveChunkStore(p,{authorize:()=>true});const ref=await store.putText(scope,text('old'));const v2=location(p),paths=[p,join(v2,'..','..'),join(v2,'..'),v2]
  chmodSync(paths[level]!,0o755);assert.throws(()=>store.stat(scope,ref.id),{code:'unsafe_store'})
 }
})
test('revocation, cancellation and producer failure close input and never seal stage',async()=>{
 for(const mode of ['revoke','cancel','throw','invalid']){
  const p=root();let allowed=true,returned=false,pulls=0;const abort=new AbortController();const store=new ArchiveChunkStore(p,{authorize:()=>allowed})
  async function* source(){try{pulls++;yield 'x'.repeat(16384);pulls++;if(mode==='revoke')allowed=false;if(mode==='cancel')abort.abort('SECRET');if(mode==='throw')throw Error('SECRET');yield mode==='invalid'?'x'.repeat(16385):'last';pulls++;yield 'unreachable'}finally{returned=true}}
  await assert.rejects(store.putText(scope,source(),{signal:abort.signal}),e=>e instanceof Error&&!e.message.includes('SECRET'))
  assert.ok(returned);assert.equal(pulls,2);allowed=true
  const db=new DatabaseSync(join(location(p),'chunks.sqlite'),{readOnly:true});assert.equal(db.prepare("SELECT count(*) AS n FROM blobs WHERE status='sealed'").get()!.n,0);db.close()
 }
})
test('raw preserves duplicate keys/number spellings and literal controls but removes nested credentials',async()=>{
 const p=root(),store=new ArchiveChunkStore(p,{authorize:()=>true});const ref=await store.putRaw(scope,raw('{"a":1e+002,"a":-0,"nested":{"api_key":{"x":"CANARY_SECRET"}},"literal":"{\\\"token\\\":\\\"literal\\\"}\\n\\u0000"}'))
 const result=Buffer.from(store.readRaw(scope,ref.id).bytes).toString();assert.ok(result.includes('1e+002,"a":-0'));assert.ok(result.includes('[REDACTED]'));assert.ok(!result.includes('CANARY_SECRET'));assert.equal(JSON.parse(result).literal,'{"token":"literal"}\n\0')
 const db=new DatabaseSync(join(location(p),'chunks.sqlite'),{readOnly:true});for(const row of db.prepare('SELECT data FROM chunks').all())assert.ok(!Buffer.from(row.data as Uint8Array).includes(Buffer.from('CANARY_SECRET')));db.close()
})
test('crash leaves sealed content readable, stage unreadable and lock not stolen',async()=>{
 const p=root(),store=new ArchiveChunkStore(p,{authorize:()=>true}),ref=await store.putText(scope,text('previous'))
 const child=fork(new URL('./helpers/archive-chunks-crash.ts',import.meta.url),[p],{stdio:['ignore','ignore','pipe','ipc']})
 try{
  await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('crash child timeout')),20000);child.once('message',()=>{clearTimeout(timer);resolve()});child.once('error',reject);child.once('exit',()=>reject(Error('early child exit')))})
  assert.equal(store.readText(scope,ref.id).content,'previous')
  child.kill('SIGKILL');await new Promise<void>(resolve=>child.once('exit',()=>resolve()))
  assert.equal(store.readText(scope,ref.id).content,'previous');await assert.rejects(store.putText(scope,text('new')),{code:'write_conflict'})
  const db=new DatabaseSync(join(location(p),'chunks.sqlite'),{readOnly:true});const rows=db.prepare("SELECT id FROM blobs WHERE status='staging'").all();assert.equal(rows.length,1);assert.throws(()=>store.stat(scope,rows[0]!.id as string),{code:'blob_not_found'});db.close()
 }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')}
})
test('large synthetic child streams beyond old body and aggregate caps under fixed heap',{timeout:180000},()=>{
 const result=spawnSync(process.execPath,['--max-old-space-size=64',new URL('./helpers/archive-chunks-memory.ts',import.meta.url).pathname],{encoding:'utf8',timeout:170000,maxBuffer:65536})
 assert.equal(result.status,0,result.stderr);const evidence=JSON.parse(result.stdout.trim());assert.ok(evidence.bodyBytes>54*1024**2);assert.ok(evidence.aggregateBytes>64*1024**2);assert.equal(evidence.count,evidence.bodyBytes+2);console.log('MEMORY_EVIDENCE',evidence)
})
test('raw late grammar errors, authorization boundaries and scope identity fail closed',async()=>{
 const p=root();let authorized=true,pulls=0,returned=false;const store=new ArchiveChunkStore(p,{authorize:()=>authorized})
 await assert.rejects(store.putRaw(scope,(async function*(){try{yield {kind:'array-start'} as const;for(let n=0;n<20000;n++){pulls++;yield {kind:'number',lexeme:'1234567890'} as const}yield {kind:'object-end'} as const}finally{returned=true}})()),{code:'invalid_json'})
 assert.ok(returned);assert.equal(pulls,20000)
 const ref=await store.putText(scope,text('previous'));assert.equal(store.stat({...scope,principal:'other'},ref.id).id,ref.id)
 const loc=join(location(p),'chunks.sqlite');const db=new DatabaseSync(loc);assert.equal(db.prepare("SELECT count(*) AS n FROM blobs WHERE status='sealed'").get()!.n,1);db.prepare('UPDATE identity SET scope=?').run('{}');db.close();const before=readFileSync(loc)
 assert.throws(()=>store.stat(scope,ref.id),{code:'unsafe_store'});assert.deepEqual(readFileSync(loc),before)
 authorized=false;assert.throws(()=>store.stat(scope,ref.id),{code:'forbidden'})
})
test('refuses symlink root and ancestors and malicious schema additions',async()=>{
 const p=root(),alias=join(root(),'alias');symlinkSync(p,alias)
 await assert.rejects(new ArchiveChunkStore(alias,{authorize:()=>true}).putText(scope,text('x')),{code:'unsafe_store'})
 const nested=join(p,'nested');mkdirSync(nested,{mode:0o700});await assert.rejects(new ArchiveChunkStore(join(alias,'nested'),{authorize:()=>true}).putText(scope,text('x')),{code:'unsafe_store'})
 const store=new ArchiveChunkStore(p,{authorize:()=>true}),ref=await store.putText(scope,text('x'));const path=join(location(p),'chunks.sqlite'),db=new DatabaseSync(path);db.exec('CREATE TRIGGER unexpected AFTER INSERT ON blobs BEGIN SELECT 1; END');db.close();const before=readFileSync(path)
 await assert.rejects(store.putText(scope,text('new')),{code:'unsafe_store'});assert.deepEqual(readFileSync(path),before);assert.throws(()=>store.stat(scope,ref.id),{code:'unsafe_store'})
})
test('source segmentation preserves UTF16 bytes and token identity across controls and long lexemes',async()=>{
 const store=new ArchiveChunkStore(root(),{authorize:()=>true}),value='a\ud800\ud83d\ude00\udfff\n\0'.repeat(6000),expected=createHash('sha256').update(Buffer.from(value,'utf16le')).digest('hex');let fingerprint:string|undefined
 for(const size of [1,2,3,7,16384]){
  const ref=await store.putText(scope,(async function*(){for(let n=0;n<value.length;n+=size)yield value.slice(n,n+size)})());assert.equal(ref.sha256,expected)
  const rawRef=await store.putRaw(scope,(async function*(){yield {kind:'array-start'} as const;yield {kind:'string-start'} as const;for(let n=0;n<value.length;n+=size)yield {kind:'string-chunk',value:value.slice(n,n+size)} as const;yield {kind:'string-end'} as const;yield {kind:'number',lexeme:'1'+'0'.repeat(4095)} as const;yield {kind:'array-end'} as const})())
  fingerprint??=rawRef.tokenSha256;assert.equal(rawRef.tokenSha256,fingerprint)
 }
})
test('unknown empty or corrupt databases are never initialized or repaired',async()=>{
 for(const bytes of [Buffer.alloc(0),Buffer.from('not a sqlite database')]){
  const p=root(),store=new ArchiveChunkStore(p,{authorize:()=>true});await store.putText(scope,text('old'));const path=join(location(p),'chunks.sqlite');writeFileSync(path,bytes)
  await assert.rejects(store.putText(scope,text('new')),e=>e instanceof Error&&/^Archive chunk store: (unsafe_store|storage_failed)$/.test(e.message));assert.deepEqual(readFileSync(path),bytes)
 }
})
test('authorized principals share one project/source namespace while grants remain current',async()=>{
 const p=root(),allowed=new Set(['owner','collaborator']);const store=new ArchiveChunkStore(p,{authorize:s=>allowed.has(s.principal)&&s.project==='project'&&s.source==='source'})
 const ref=await store.putText(scope,text('shared'));const collaborator={...scope,principal:'collaborator'}
 assert.equal(store.readText(collaborator,ref.id).content,'shared');assert.equal(store.stat(collaborator,ref.id).sha256,ref.sha256)
 const second=await store.putText(collaborator,text('second'));assert.equal(store.readText(scope,second.id).content,'second');assert.equal(readdirSync(p).length,1)
 allowed.delete('collaborator');assert.throws(()=>store.stat(collaborator,ref.id),{code:'forbidden'});assert.throws(()=>store.stat({...scope,principal:'outside'},ref.id),{code:'forbidden'});assert.throws(()=>store.stat({...scope,source:'other'},ref.id),{code:'forbidden'})
})
test('raw byte ranges are bounded, may split UTF8, and reject invalid limits',async()=>{
 const store=new ArchiveChunkStore(root(),{authorize:()=>true}),ref=await store.putRaw(scope,raw('"😀"'))
 assert.deepEqual(store.readRaw(scope,ref.id,{offsetBytes:2,maxBytes:1}).bytes,Buffer.from([0x9f]))
 assert.equal(store.readRaw(scope,ref.id,{offsetBytes:ref.bytes}).nextOffsetBytes,null)
 for(const request of [{maxBytes:0},{maxBytes:65537},{offsetBytes:-1},{offsetBytes:ref.bytes+1}])assert.throws(()=>store.readRaw(scope,ref.id,request),{code:'invalid_input'})
})
test('unknown WAL validation changes no existing bytes or directory entries, with and without SHM',async()=>{
 for(const fixture of ['unknown-wal','identity-wal'])for(const keepShm of [false,true]){
  const p=root(),store=new ArchiveChunkStore(p,{authorize:()=>true});await store.putText(scope,text('establish paths'));const dir=location(p),path=join(dir,'chunks.sqlite');if(fixture==='unknown-wal')unlinkSync(path)
  const child=fork(new URL('./helpers/archive-chunks-crash.ts',import.meta.url),[path,fixture],{stdio:['ignore','ignore','pipe','ipc']})
  try{await new Promise<void>((resolve,reject)=>{child.once('message',()=>resolve());child.once('error',reject);child.once('exit',()=>reject(Error('fixture exited')))});child.kill('SIGKILL');await new Promise<void>(resolve=>child.once('exit',()=>resolve()));if(!keepShm)unlinkSync(path+'-shm')
   const snapshot=()=>new Map(readdirSync(dir).map(name=>[name,createHash('sha256').update(readFileSync(join(dir,name))).digest('hex')]));const before=snapshot()
   assert.throws(()=>store.stat(scope,'00000000-0000-4000-8000-000000000000'))
   assert.deepEqual(snapshot(),before)
   await assert.rejects(store.putText(scope,text('reject unknown')));assert.deepEqual(snapshot(),before)
  }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')}
 }
})
test('cold WAL reads recover genuine WAL-only sealed content without requiring SHM',async()=>{
 const p=root(),store=new ArchiveChunkStore(p,{authorize:()=>true});await store.putText(scope,text('previous'))
 const child=fork(new URL('./helpers/archive-chunks-crash.ts',import.meta.url),[p,'sealed-wal'],{stdio:['ignore','ignore','pipe','ipc']});let sealed:string|undefined
 try{await new Promise<void>((resolve,reject)=>{child.on('message',m=>{if(typeof m==='object'&&m&&'sealed'in m)sealed=(m.sealed as {id:string}).id;if(m==='staged')resolve()});child.once('error',reject);child.once('exit',()=>reject(Error('fixture exited')))});child.kill('SIGKILL');await new Promise<void>(resolve=>child.once('exit',()=>resolve()));assert.ok(sealed)
 const path=join(location(p),'chunks.sqlite'),main=new DatabaseSync('file:'+path+'?immutable=1',{readOnly:true});assert.equal(main.prepare('SELECT count(*) AS n FROM blobs WHERE id=?').get(sealed)!.n,0);main.close()
 unlinkSync(path+'-shm');assert.equal(store.readText(scope,sealed).content,'sealed only in WAL')
 }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')}
})

import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
test('first creation synchronizes every private directory parent and database namespace before success',async(t)=>{
 const p=root(),events:{kind:string;path:string}[]=[],descriptors=new Map<number,string>(),originalOpen=fs.openSync,originalSync=fs.fsyncSync,originalMkdir=fs.mkdirSync
 t.mock.method(fs,'openSync',((...args:Parameters<typeof fs.openSync>)=>{const fd=originalOpen(...args);descriptors.set(fd,String(args[0]));if(String(args[0]).endsWith('chunks.sqlite')&&(Number(args[1])&fs.constants.O_CREAT))events.push({kind:'database',path:String(args[0])});return fd})as typeof fs.openSync)
 t.mock.method(fs,'mkdirSync',((...args:Parameters<typeof fs.mkdirSync>)=>{const result=originalMkdir(...args);events.push({kind:'mkdir',path:String(args[0])});return result})as typeof fs.mkdirSync)
 t.mock.method(fs,'fsyncSync',(fd:number)=>{if(fs.fstatSync(fd).isDirectory())events.push({kind:'sync',path:descriptors.get(fd)!});originalSync(fd)})
 syncBuiltinESMExports()
 try{
  const store=new ArchiveChunkStore(p,{authorize:()=>true});await store.putText(scope,text('durable namespace'))
  const creations=events.filter(e=>e.kind==='mkdir'&&e.path.startsWith(p+'/'));assert.equal(creations.length,3)
  for(const event of creations){const index=events.indexOf(event);assert.ok(events.slice(index+1).some(e=>e.kind==='sync'&&e.path===join(event.path,'..')),`parent sync for ${event.path}`)}
  const databaseIndex=events.findIndex(e=>e.kind==='database');assert.ok(databaseIndex>=0);assert.ok(events.slice(databaseIndex+1).some(e=>e.kind==='sync'&&e.path===location(p)))
  assert.equal(events.at(-1)!.kind,'sync');assert.equal(events.at(-1)!.path,p)
 }finally{t.mock.restoreAll();syncBuiltinESMExports()}
})
function walChecksum(data:Buffer,seed:[number,number],little:boolean):[number,number]{let[a,b]=seed;for(let n=0;n<data.length;n+=8){a=(a+(little?data.readUInt32LE(n):data.readUInt32BE(n))+b)>>>0;b=(b+(little?data.readUInt32LE(n+4):data.readUInt32BE(n+4))+a)>>>0}return[a,b]}
test('WAL validation checks every frame, commit boundary and configurable scan budget without source mutation',async()=>{
 for(const variant of ['salt','checksum','half-frame','uncommitted','committed-unknown','budget','big-endian']){
  const p=root(),store=new ArchiveChunkStore(p,{authorize:()=>true});await store.putText(scope,text('checkpointed'))
  const child=fork(new URL('./helpers/archive-chunks-crash.ts',import.meta.url),[p,'sealed-wal'],{stdio:['ignore','ignore','pipe','ipc']});let sealed:string|undefined
  try{
   await new Promise<void>((resolve,reject)=>{child.on('message',m=>{if(typeof m==='object'&&m&&'sealed'in m)sealed=(m.sealed as {id:string}).id;if(m==='staged')resolve()});child.once('error',reject);child.once('exit',()=>reject(Error('fixture exited')))});child.kill('SIGKILL');await new Promise<void>(resolve=>child.once('exit',()=>resolve()));assert.ok(sealed)
   const dir=location(p),path=join(dir,'chunks.sqlite'),walPath=path+'-wal',wal=readFileSync(walPath),last=wal.length-4120
   if(variant==='salt'){wal[last+8]^=1;writeFileSync(walPath,wal)}
   if(variant==='checksum'){wal[last+16]^=1;writeFileSync(walPath,wal)}
   if(variant==='half-frame')fs.appendFileSync(walPath,Buffer.alloc(103))
   if(variant==='uncommitted'||variant==='committed-unknown'){
    const data=Buffer.from(readFileSync(path).subarray(0,4096));data.writeUInt32BE(99,60)
    const frame=Buffer.alloc(24);frame.writeUInt32BE(1,0);if(variant==='committed-unknown')frame.writeUInt32BE(wal.readUInt32BE(last+4),4);wal.copy(frame,8,16,24)
    const checksum=walChecksum(data,walChecksum(frame.subarray(0,8),[wal.readUInt32BE(last+16),wal.readUInt32BE(last+20)],wal.readUInt32BE(0)===0x377f0682),wal.readUInt32BE(0)===0x377f0682);frame.writeUInt32BE(checksum[0],16);frame.writeUInt32BE(checksum[1],20)
    fs.appendFileSync(walPath,frame);fs.appendFileSync(walPath,data)
   }
   if(variant==='big-endian'){
    wal.writeUInt32BE(0x377f0683,0);let checksum=walChecksum(wal.subarray(0,24),[0,0],false);wal.writeUInt32BE(checksum[0],24);wal.writeUInt32BE(checksum[1],28)
    for(let at=32;at<wal.length;at+=4120){checksum=walChecksum(wal.subarray(at+24,at+4120),walChecksum(wal.subarray(at,at+8),checksum,false),false);wal.writeUInt32BE(checksum[0],at+16);wal.writeUInt32BE(checksum[1],at+20)}writeFileSync(walPath,wal)
   }
   if(variant==='uncommitted'||variant==='big-endian'){unlinkSync(path+'-shm');assert.equal(store.readText(scope,sealed).content,'sealed only in WAL')}
   else{
    const snapshot=()=>new Map(readdirSync(dir).map(name=>[name,createHash('sha256').update(readFileSync(join(dir,name))).digest('hex')])),before=snapshot()
    const reader=variant==='budget'?new ArchiveChunkStore(p,{authorize:()=>true,maxWalValidationBytes:32}):store
    assert.throws(()=>reader.stat(scope,sealed!),{code:variant==='budget'?'budget_exceeded':'unsafe_store'});assert.deepEqual(snapshot(),before)
   }
  }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')}
 }
 for(const budget of [0,-1,1.5,NaN,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>new ArchiveChunkStore(root(),{authorize:()=>true,maxWalValidationBytes:budget}),{code:'invalid_input'})
})
test('fixed header format supports maximum identity overflow and rejects relocated schema identity without adoption',async()=>{
 const p=root(),maximum={...scope,project:'\x01'.repeat(4096),source:'\x02'.repeat(4096)},store=new ArchiveChunkStore(p,{authorize:()=>true}),ref=await store.putText(maximum,text('maximum scope'))
 assert.equal(new ArchiveChunkStore(p,{authorize:()=>true}).readText(maximum,ref.id).content,'maximum scope')
 const q=root(),other=new ArchiveChunkStore(q,{authorize:()=>true});await other.putText(scope,text('old'));const path=join(location(q),'chunks.sqlite'),original=new DatabaseSync(path)
 const schema=original.prepare("SELECT name,sql FROM sqlite_master WHERE type='table'").all();original.close();unlinkSync(path)
 const db=new DatabaseSync(path);chmodSync(path,0o600);db.exec('PRAGMA page_size=4096; PRAGMA journal_mode=WAL')
 for(const r of schema)if(r.name!=='identity')db.exec(r.sql as string)
 db.exec('CREATE TABLE padding(data BLOB)');db.prepare('INSERT INTO padding VALUES (?)').run(Buffer.alloc(300000));db.exec(schema.find(r=>r.name==='identity')!.sql as string);db.prepare('INSERT INTO identity VALUES (?,?)').run(1,JSON.stringify({project:scope.project,source:scope.source}));db.exec('DROP TABLE padding; PRAGMA user_version=1')
 assert.ok((db.prepare("SELECT rootpage FROM sqlite_master WHERE name='identity'").get()!.rootpage as number)>32);assert.equal(db.prepare('SELECT version FROM identity').get()!.version,1);db.close()
 const before=readFileSync(path);assert.throws(()=>other.stat(scope,'00000000-0000-4000-8000-000000000000'));assert.deepEqual(readFileSync(path),before)
})
test('prevalidation rejects rollback journals and leaves every source artifact unchanged',async()=>{
 const p=root(),store=new ArchiveChunkStore(p,{authorize:()=>true}),ref=await store.putText(scope,text('old')),dir=location(p);writeFileSync(join(dir,'chunks.sqlite-journal'),'unsupported journal',{mode:0o600})
 const snapshot=()=>new Map(readdirSync(dir).map(name=>[name,createHash('sha256').update(readFileSync(join(dir,name))).digest('hex')])),before=snapshot()
 assert.throws(()=>store.stat(scope,ref.id),{code:'unsafe_store'});await assert.rejects(store.putText(scope,text('new')),{code:'unsafe_store'});assert.deepEqual(snapshot(),before)
})
test('failed parent synchronization is retried for the complete existing namespace chain',async(t)=>{
 const p=root(),seen:string[]=[],fds=new Map<number,string>(),originalOpen=fs.openSync,originalSync=fs.fsyncSync;let failParent=true
 t.mock.method(fs,'openSync',((...args:Parameters<typeof fs.openSync>)=>{const fd=originalOpen(...args);fds.set(fd,String(args[0]));return fd})as typeof fs.openSync)
 t.mock.method(fs,'fsyncSync',(fd:number)=>{const path=fds.get(fd)!;seen.push(path);if(path===p&&failParent)throw Error('injected parent fsync failure');originalSync(fd)})
 syncBuiltinESMExports()
 try{
  const store=new ArchiveChunkStore(p,{authorize:()=>true});await assert.rejects(store.putText(scope,text('first')),{code:'storage_failed'});assert.equal(readdirSync(p).length,1)
  failParent=false;seen.length=0;const ref=await store.putText(scope,text('retry'));assert.equal(store.readText(scope,ref.id).content,'retry')
  const dir=location(p);for(const path of [p,join(dir,'..','..'),join(dir,'..'),dir])assert.ok(seen.includes(path),`retry synchronizes ${path}`)
 }finally{t.mock.restoreAll();syncBuiltinESMExports()}
})
test('namespace sync failure before sealing leaves no sealed blob and a subsequent retry succeeds',async(t)=>{
 const p=root(),fds=new Map<number,string>(),originalOpen=fs.openSync,originalSync=fs.fsyncSync;let inject=true
 t.mock.method(fs,'openSync',((...args:Parameters<typeof fs.openSync>)=>{const fd=originalOpen(...args);fds.set(fd,String(args[0]));return fd})as typeof fs.openSync)
 t.mock.method(fs,'fsyncSync',(fd:number)=>{
  if(inject&&fds.get(fd)===location(p)){
   let db:DatabaseSync|undefined,hasBlob=false
   try{db=new DatabaseSync(join(location(p),'chunks.sqlite'),{readOnly:true});hasBlob=(db.prepare('SELECT count(*) AS n FROM blobs').get()!.n as number)>0}catch{}finally{db?.close()}
   if(hasBlob)throw Error('injected final namespace fsync failure')
  }
  originalSync(fd)
 });syncBuiltinESMExports()
 try{
  const store=new ArchiveChunkStore(p,{authorize:()=>true});await assert.rejects(store.putText(scope,text('not published')),{code:'storage_failed'})
  const db=new DatabaseSync(join(location(p),'chunks.sqlite'),{readOnly:true});assert.equal(db.prepare("SELECT count(*) AS n FROM blobs WHERE status='sealed'").get()!.n,0);db.close()
  inject=false;const ref=await store.putText(scope,text('retry'));assert.equal(store.readText(scope,ref.id).content,'retry')
 }finally{t.mock.restoreAll();syncBuiltinESMExports()}
})
