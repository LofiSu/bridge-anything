import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,realpathSync,copyFileSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {afterEach,it} from 'node:test'
import assert from 'node:assert/strict'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'
import {cursorCliInventory,cursorCliRecords} from '../src/archive/catalog-cursor-cli-producer.ts'
import type {ArchiveChunkStore} from '../src/archive/chunk-store.ts'

const roots:string[]=[]
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
const digest=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex')
const varint=(value:number)=>{const bytes:number[]=[];do{let byte=value&127;value=Math.floor(value/128);if(value)byte|=128;bytes.push(byte)}while(value);return Buffer.from(bytes)}
const field=(number:number,value:Uint8Array)=>Buffer.concat([varint(number*8+2),varint(value.length),value])
function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'cursor-cli-')));roots.push(root)
 const bucket='a'.repeat(32),session=join(root,bucket,'session-one');mkdirSync(session,{recursive:true,mode:0o700})
 const database=new DatabaseSync(join(session,'store.db'))
 database.exec('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE blobs(id TEXT PRIMARY KEY,data BLOB)')
 const put=(data:Buffer)=>{const id=digest(data);database.prepare('INSERT INTO blobs(id,data) VALUES(?,?)').run(id,data);return Buffer.from(id,'hex')}
 const archived=put(Buffer.from(JSON.stringify({role:'user',content:'<user_query>Old question</user_query>'})))
 const archive=put(field(1,archived))
 const current=put(Buffer.from(JSON.stringify({role:'assistant',content:[{type:'tool-call',toolName:'read',input:'{"api_key":"cli-secret"}',output:'{"token":"output-secret"}'},{type:'text',text:'Current reply'}]})))
 const state=put(Buffer.concat([field(13,archive),field(1,current)]))
 const meta={agentId:'session-one',name:'CLI session',createdAt:1700000000000,latestRootBlobId:state.toString('hex')}
 database.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('0',Buffer.from(JSON.stringify(meta)).toString('hex'))
 database.close()
 writeFileSync(join(session,'meta.json'),JSON.stringify({title:'CLI session',createdAtMs:1700000000000,cwd:'/demo'}))
 const archiveRoot=mkdtempSync(join(tmpdir(),'cursor-cli-archive-'));roots.push(archiveRoot)
 const grants={owner:['demo'],reader:['demo'],outsider:[]}
 const legacy=new ExportService(archiveRoot,grants,{cursor:{project:'demo',kind:'cursor-cli-sqlite',root}})
 return {root,session,archiveId:archive,currentId:current,v2:new ExportV2Service(archiveRoot,legacy,grants)}
}

it('exports archived and current Cursor CLI messages through the scoped v2 catalog',async()=>{
 const {v2}=fixture()
 assert.equal(v2.sources('owner','demo').sources[0]?.kind,'cursor-cli-sqlite')
 const done=await v2.run('owner','demo','cursor')
 assert.equal(done.status.state,'published')
 const listed=await v2.query('reader','demo','cursor',{type:'list'})
 assert.equal(listed.items[0]?.title,'CLI session')
 const conversation=listed.items[0]!.id
 const records=await v2.query('reader','demo','cursor',{type:'records',conversation})
 assert.deepEqual(records.items.map(item=>item.role),['user','assistant'])
 const old=await v2.query('reader','demo','cursor',{type:'text',conversation,message:records.items[0]!.id})
 assert.equal(old.content,'Old question')
 const raw=await v2.query('reader','demo','cursor',{type:'raw',conversation,message:records.items[1]!.id})
 assert.doesNotMatch(Buffer.from(raw.data,'base64').toString(),/cli-secret|output-secret/)
 await assert.rejects(v2.query('outsider','demo','cursor',{type:'list'}),/forbidden/)
})

it('reports a missing referenced blob without publishing a false complete conversation',async()=>{
 const {session,v2}=fixture()
 const db=new DatabaseSync(join(session,'store.db'))
 db.prepare("DELETE FROM blobs WHERE CAST(data AS TEXT) LIKE '%Old question%'").run();db.close()
 const done=await v2.run('owner','demo','cursor')
 const facts=await v2.query('owner','demo','cursor',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(facts.items.some(item=>item.code==='invalid_cursor_cli_session'),true)
 const listed=await v2.query('owner','demo','cursor',{type:'list'})
 assert.equal(listed.items.length,0)
})

it('rejects resume when another Cursor CLI session changes',async()=>{
 const {root,session,v2}=fixture()
 const sibling=join(root,'a'.repeat(32),'session-two');mkdirSync(sibling,{mode:0o700})
 copyFileSync(join(session,'store.db'),join(sibling,'store.db'))
 copyFileSync(join(session,'meta.json'),join(sibling,'meta.json'))
 const first=await v2.run('owner','demo','cursor')
 assert.equal(first.status.state,'paused')
 writeFileSync(join(sibling,'meta.json'),JSON.stringify({title:'Changed title'}))
 await assert.rejects(v2.run('owner','demo','cursor',1,first.status.job,first.status.resume!),/fingerprint|source/i)
})

it('reads an uncheckpointed Cursor CLI WAL without writing the native database',async()=>{
 const {session,v2}=fixture(),path=join(session,'store.db')
 const db=new DatabaseSync(path)
 try{
  db.exec('PRAGMA journal_mode=WAL')
  const row=db.prepare("SELECT value FROM meta WHERE key='0'").get()!
  const meta=JSON.parse(Buffer.from(String(row.value),'hex').toString()) as Record<string,unknown>
  meta.name='WAL title'
  db.prepare("UPDATE meta SET value=? WHERE key='0'").run(Buffer.from(JSON.stringify(meta)).toString('hex'))
  const before=statSync(path),walBefore=statSync(path+'-wal')
  const done=await v2.run('owner','demo','cursor')
  assert.equal(done.status.state,'published')
  const after=statSync(path),walAfter=statSync(path+'-wal')
  assert.equal(after.mtimeMs,before.mtimeMs)
  assert.equal(walAfter.mtimeMs,walBefore.mtimeMs)
 }finally{db.close()}
})

it('keeps unchanged message IDs after an older archive is prepended',async()=>{
 const {session,archiveId,currentId,v2}=fixture()
 await v2.run('owner','demo','cursor')
 const before=await v2.query('owner','demo','cursor',{type:'list'})
 const original=await v2.query('owner','demo','cursor',{type:'records',conversation:before.items[0]!.id})
 const db=new DatabaseSync(join(session,'store.db'))
 try{
  const put=(data:Buffer)=>{const id=digest(data);db.prepare('INSERT INTO blobs(id,data) VALUES(?,?)').run(id,data);return Buffer.from(id,'hex')}
  const older=put(Buffer.from(JSON.stringify({role:'user',content:'Older question'})))
  const newArchive=put(field(1,older))
  const state=put(Buffer.concat([field(13,newArchive),field(13,archiveId),field(1,currentId)]))
  const row=db.prepare("SELECT value FROM meta WHERE key='0'").get()!
  const meta=JSON.parse(Buffer.from(String(row.value),'hex').toString()) as Record<string,unknown>
  meta.latestRootBlobId=state.toString('hex')
  db.prepare("UPDATE meta SET value=? WHERE key='0'").run(Buffer.from(JSON.stringify(meta)).toString('hex'))
 }finally{db.close()}
 await v2.run('owner','demo','cursor')
 const after=await v2.query('owner','demo','cursor',{type:'records',conversation:before.items[0]!.id})
 assert.equal(after.items.length,3)
 assert.deepEqual(after.items.slice(1).map(item=>item.id),original.items.map(item=>item.id))
})

it('bounds cumulative decode work even when one small database repeats a large blob',async()=>{
 const {session,v2}=fixture()
 const db=new DatabaseSync(join(session,'store.db'))
 try{
  const value=Buffer.from(JSON.stringify({role:'user',content:'x'.repeat(600000)})),id=digest(value)
  db.prepare('INSERT INTO blobs(id,data) VALUES(?,?)').run(id,value)
  const state=Buffer.concat(Array.from({length:60},()=>field(1,Buffer.from(id,'hex')))),root=digest(state)
  db.prepare('INSERT INTO blobs(id,data) VALUES(?,?)').run(root,state)
  const row=db.prepare("SELECT value FROM meta WHERE key='0'").get()!
  const meta=JSON.parse(Buffer.from(String(row.value),'hex').toString()) as Record<string,unknown>
  meta.latestRootBlobId=root
  db.prepare("UPDATE meta SET value=? WHERE key='0'").run(Buffer.from(JSON.stringify(meta)).toString('hex'))
 }finally{db.close()}
 const done=await v2.run('owner','demo','cursor')
 const facts=await v2.query('owner','demo','cursor',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(facts.items.some(item=>item.code==='invalid_cursor_cli_session'),true)
})

it('reports an inventory WAL removed before a session read as a source change',async()=>{
 const {root,session}=fixture(),db=new DatabaseSync(join(session,'store.db'))
 db.exec('PRAGMA journal_mode=WAL')
 db.prepare("UPDATE meta SET value=value WHERE key='0'").run()
 const inventory=cursorCliInventory(root)
 assert.equal(inventory.entries.length,1)
 db.close()
 const records=[]
 for await(const record of cursorCliRecords(inventory,0,1,{principal:'owner',project:'demo',source:'cursor'} as never,{} as ArchiveChunkStore))records.push(record)
 assert.equal(records[0]?.type,'failure')
})

it('isolates a malformed Cursor CLI schema and still exports the next session',async()=>{
 const {root,session,v2}=fixture(),sibling=join(root,'a'.repeat(32),'session-two')
 mkdirSync(sibling,{mode:0o700});copyFileSync(join(session,'store.db'),join(sibling,'store.db'))
 const bad=new DatabaseSync(join(session,'store.db'))
 bad.exec('DROP TABLE blobs; CREATE TABLE blobs(id TEXT PRIMARY KEY, wrong BLOB)');bad.close()
 const first=await v2.run('owner','demo','cursor')
 const done=await v2.run('owner','demo','cursor',1,first.status.job,first.status.resume!)
 const facts=await v2.query('owner','demo','cursor',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(facts.items.some(item=>item.code==='invalid_cursor_cli_session'),true)
 const listed=await v2.query('owner','demo','cursor',{type:'list'})
 assert.equal(listed.items.length,1)
 assert.match(listed.items[0]!.id,/session-two/)
})

it('isolates a hashed but invalid UTF-8 message blob',async()=>{
 const {session,v2}=fixture(),db=new DatabaseSync(join(session,'store.db'))
 try{
  const invalid=Buffer.from([0xff,0xfe]),id=digest(invalid)
  db.prepare('INSERT INTO blobs(id,data) VALUES(?,?)').run(id,invalid)
  const state=field(1,Buffer.from(id,'hex')),root=digest(state)
  db.prepare('INSERT INTO blobs(id,data) VALUES(?,?)').run(root,state)
  const row=db.prepare("SELECT value FROM meta WHERE key='0'").get()!
  const meta=JSON.parse(Buffer.from(String(row.value),'hex').toString()) as Record<string,unknown>
  meta.latestRootBlobId=root
  db.prepare("UPDATE meta SET value=? WHERE key='0'").run(Buffer.from(JSON.stringify(meta)).toString('hex'))
 }finally{db.close()}
 const done=await v2.run('owner','demo','cursor')
 const facts=await v2.query('owner','demo','cursor',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(facts.items.some(item=>item.code==='invalid_cursor_cli_session'),true)
})
