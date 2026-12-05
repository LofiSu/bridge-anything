import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {chmodSync,mkdtempSync,mkdirSync,realpathSync,rmSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'
import {crushSqliteInventory} from '../src/archive/catalog-crush-sqlite-producer.ts'

function setup(){
 const base=realpathSync(mkdtempSync(join(tmpdir(),'bridge-crush-sqlite-'))),history=join(base,'history'),archive=join(base,'archive')
 mkdirSync(history,{mode:0o700});mkdirSync(archive,{mode:0o700})
 const db=new DatabaseSync(join(history,'crush.db'))
 db.exec('CREATE TABLE sessions(id TEXT PRIMARY KEY,parent_session_id TEXT,title TEXT NOT NULL,message_count INTEGER NOT NULL,prompt_tokens INTEGER NOT NULL,completion_tokens INTEGER NOT NULL,cost REAL NOT NULL,updated_at INTEGER NOT NULL,created_at INTEGER NOT NULL); CREATE TABLE messages(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,role TEXT NOT NULL,parts TEXT NOT NULL,model TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,finished_at INTEGER)')
 const add=(id:string,body:string,bad=false)=>{
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?)').run(id,null,`Session ${id}`,1,0,0,0,1700000000,1700000000)
  db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?)').run(`m-${id}`,id,'user',bad?'{bad':JSON.stringify([{type:'text',data:{text:body}},{type:'binary',data:{Data:Buffer.from('image bytes').toString('base64'),Path:'image.png'}}]),null,1700000000,1700000000,null)
 }
 const grants={owner:['demo'],reader:['demo'],outsider:[]},legacy=new ExportService(archive,grants,{crush:{project:'demo',kind:'crush-sqlite-snapshot',root:history}})
 return {base,history,db,add,v2:new ExportV2Service(archive,legacy,grants),close:()=>{db.close();rmSync(base,{recursive:true,force:true})}}
}

test('Crush SQLite pages authorized sessions, retains raw and binary, isolates bad sessions',async()=>{
 const f=setup();try{
  f.add('a','native needle');f.add('b','bad',true)
  const first=await f.v2.run('owner','demo','crush',1)
  assert.equal(first.nextPosition,1)
  const last=await f.v2.run('owner','demo','crush',1,first.status.job,first.status.resume!)
  assert.equal(last.status.state,'published');assert.equal(last.status.completeness,'partial')
  const listed=await f.v2.query('reader','demo','crush',{type:'list'})
  assert.equal(listed.items.length,1)
  const id=listed.items[0]!.id
  assert.equal((await f.v2.query('reader','demo','crush',{type:'records',conversation:id})).items[0]?.id,'m-a')
  assert.match((await f.v2.query('reader','demo','crush',{type:'text',conversation:id,message:'m-a'})).content,/native needle/)
  const raw=await f.v2.query('reader','demo','crush',{type:'raw',conversation:id,message:'m-a'})
  assert.match(Buffer.from(raw.data,'base64').toString(),/"type":"binary"/)
  assert.equal((await f.v2.query('owner','demo','crush',{type:'facts',job:last.status.job,kind:'failure'})).items[0]?.code,'invalid_crush_sqlite_session')
  await assert.rejects(f.v2.query('outsider','demo','crush',{type:'list'}),/forbidden/)
 }finally{f.close()}
})

test('Crush SQLite resume rejects changed snapshot and symlinked source',async()=>{
 const f=setup();try{
  f.add('a','first');f.add('b','second')
  const first=await f.v2.run('owner','demo','crush',1)
  f.add('c','third')
  await assert.rejects(f.v2.run('owner','demo','crush',1,first.status.job,first.status.resume!),/fingerprint|source/i)
 }finally{f.close()}
 const f2=setup();try{
  f2.db.close();rmSync(join(f2.history,'crush.db'));symlinkSync(join(f2.base,'outside.db'),join(f2.history,'crush.db'))
  await assert.rejects(f2.v2.run('owner','demo','crush'),/unsafe|ENOENT/i)
 }finally{rmSync(f2.base,{recursive:true,force:true})}
})

test('Crush SQLite rejects a group-writable source ancestor',async()=>{
 const base=realpathSync(mkdtempSync(join(tmpdir(),'bridge-crush-unsafe-parent-'))),parent=join(base,'group'),root=join(parent,'history')
 try{mkdirSync(parent,{mode:0o770});chmodSync(parent,0o770);mkdirSync(root,{mode:0o700});await assert.rejects(crushSqliteInventory(root),/unsafe Crush SQLite parent/)}finally{rmSync(base,{recursive:true,force:true})}
})
