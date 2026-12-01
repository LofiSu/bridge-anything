import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, openSync, unlinkSync, writeSync, type Stats } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ChunkScope } from './chunk-store.ts'
import { catalogHeaderSnapshot, ChunkHeaderError } from './chunk-store-header.ts'
import { syncChunkDirectory, privateArchiveFile, sameArchiveInode, privateArchiveDirectory, privateArchiveAncestors } from './chunk-store-fs.ts'
import { columns, statement, validRow } from './catalog-sql.ts'
import { CatalogError, fail, integer } from './catalog-types.ts'

export const catalogSchema = [
 'CREATE TABLE identity(version INTEGER NOT NULL,scope TEXT NOT NULL)',
 'CREATE TABLE head(id INTEGER PRIMARY KEY,revision INTEGER,next_revision INTEGER NOT NULL,cursor_key TEXT NOT NULL)',
 'CREATE TABLE jobs(rev INTEGER PRIMARY KEY,nonce TEXT NOT NULL,owner TEXT NOT NULL,base INTEGER,state TEXT NOT NULL,fingerprint TEXT NOT NULL,adapter TEXT NOT NULL,checkpoint INTEGER NOT NULL,position TEXT NOT NULL,manifest TEXT NOT NULL,counts TEXT NOT NULL,complete TEXT NOT NULL,resume_hash TEXT NOT NULL,checkpoint_counts TEXT NOT NULL,recovery TEXT NOT NULL,control INTEGER NOT NULL,lease TEXT NOT NULL)',
 'CREATE TABLE conversations(rev INTEGER NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,raw TEXT,state TEXT NOT NULL,semantics TEXT,known INTEGER NOT NULL,count INTEGER NOT NULL,source_count INTEGER,seen_count INTEGER NOT NULL,next_pos INTEGER NOT NULL,epoch INTEGER NOT NULL,PRIMARY KEY(rev,id))',
 'CREATE TABLE messages(rev INTEGER NOT NULL,conv TEXT NOT NULL,id TEXT NOT NULL,role TEXT NOT NULL,stamp TEXT,content TEXT NOT NULL,raw TEXT,attachments TEXT NOT NULL,logical TEXT NOT NULL,grp INTEGER NOT NULL,pos INTEGER NOT NULL,seen INTEGER,latest INTEGER,epoch INTEGER NOT NULL,PRIMARY KEY(rev,conv,id))',
 'CREATE TABLE facts(rev INTEGER NOT NULL,kind TEXT NOT NULL,seq INTEGER NOT NULL,data TEXT NOT NULL,epoch INTEGER NOT NULL,PRIMARY KEY(rev,kind,seq))',
 'CREATE INDEX message_order ON messages(rev,conv,grp,pos,id)',
] as const
const roots:Record<string,number>={identity:2,head:3,jobs:4,conversations:5,sqlite_autoindex_conversations_1:6,messages:7,sqlite_autoindex_messages_1:8,facts:9,sqlite_autoindex_facts_1:10,message_order:11}
export const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
export const same=sameArchiveInode
export const privateFile=(path:string,optional=false)=>privateArchiveFile(path,()=>fail('unsafe_store'),optional)
const directory=(path:string,create=false)=>privateArchiveDirectory(path,()=>fail('unsafe_store'),create)
const ancestors=(path:string)=>privateArchiveAncestors(path,()=>fail('unsafe_store'))
function missing(e:unknown){return (e as NodeJS.ErrnoException).code==='ENOENT'}
export interface Location {path:string;dir:string;validate:()=>void;sync:()=>void}
export class CatalogStorage {
 private leaseIdentity:Stats|undefined
 readonly root:string
 readonly check:()=>void
 readonly scope:Readonly<ChunkScope>
 readonly walBudget:number
 constructor(root:string,scope:Readonly<ChunkScope>,check:()=>void,walBudget:number){this.root=resolve(root);this.scope=scope;this.check=check;this.walBudget=walBudget}
 location(create:boolean):Location|undefined {
  this.check();ancestors(this.root);directory(this.root)
  let dir=this.root;const dirs=[{path:dir,stat:lstatSync(dir)}]
  for(const part of [digest(this.scope.project),digest(this.scope.source),'v2']){
   dir=join(dir,part);try{directory(dir,create)}catch(e){if(!create&&missing(e))return;throw e}
   dirs.push({path:dir,stat:lstatSync(dir)})
  }
  const path=join(dir,'catalog.sqlite');let identity:Stats|undefined
  const validate=()=>{
   this.check();ancestors(this.root)
   for(const d of dirs){directory(d.path);if(!same(d.stat,lstatSync(d.path)))fail('unsafe_store')}
   const current=privateFile(path,true)
   if(identity&&(!current||!same(identity,current)))fail('unsafe_store')
   identity??=current
   for(const suffix of ['-wal','-shm','-journal'])privateFile(path+suffix,true)
   const lease=privateFile(join(dir,'.catalog-writer'),true)
   if(this.leaseIdentity&&(!lease||!same(this.leaseIdentity,lease)))fail('unsafe_store')
  }
  const sync=()=>{validate();for(const d of [...dirs].reverse())syncChunkDirectory(d.path,d.stat);validate()}
  validate();return{path,dir,validate,sync}
 }
 acquire(loc:Location):()=>void {
  loc.validate();const path=join(loc.dir,'.catalog-writer');let lock:Stats
  try{const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);lock=fstatSync(fd);try{writeSync(fd,randomUUID())}finally{closeSync(fd)}}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')fail('write_conflict');throw e}
  this.leaseIdentity=lock
  return()=>{try{const now=privateFile(path,true);if(now&&same(lock,now))unlinkSync(path)}catch{/* Never delete replaced artifacts. */}finally{this.leaseIdentity=undefined}}
 }
 open(loc:Location,write:boolean,create=false):DatabaseSync|undefined {
  loc.validate();let original=privateFile(loc.path,true),created=false
  if(!original){
   if(!write||!create)return
   const fd=openSync(loc.path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600)
   original=fstatSync(fd);closeSync(fd);syncChunkDirectory(loc.dir,lstatSync(loc.dir));created=true
  }
  let db:DatabaseSync|undefined,header:ReturnType<typeof catalogHeaderSnapshot>|undefined
  try{
   if(!created)header=catalogHeaderSnapshot(loc.path,loc.validate,this.walBudget)
   db=new DatabaseSync(header?.path??loc.path,{readOnly:!created})
   if(!same(original,privateFile(loc.path)!))fail('unsafe_store')
   if(!created){
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA cache_size=-1024; PRAGMA mmap_size=0')
    const rows=statement(db,`SELECT ${columns(['name','type','sql'],['rootpage'],['sql'])} FROM sqlite_schema LIMIT 11`).all()
    for(const row of rows)validRow(row)
    if(rows.length!==10||rows.some(r=>typeof r.name!=='string'||integer(r.rootpage,1)!==roots[r.name]||(r.sql!==null&&!catalogSchema.includes(r.sql as typeof catalogSchema[number]))||((r.sql===null)!==r.name.startsWith('sqlite_autoindex_'))))fail('unsafe_store')
    const ids=statement(db,`SELECT ${columns(['scope'],['version'])} FROM identity LIMIT 2`).all()
    for(const row of ids)validRow(row)
    if(ids.length!==1||integer(ids[0]!.version)!==2||ids[0]!.scope!==JSON.stringify({project:this.scope.project,source:this.scope.source})||db.prepare('PRAGMA user_version').get()!.user_version!==2||db.prepare('PRAGMA auto_vacuum').get()!.auto_vacuum!==0)fail('unsafe_store')
    loc.validate();db.close();header!.dispose();header=undefined
    db=new DatabaseSync(loc.path,{readOnly:!write})
    if(!same(original,privateFile(loc.path)!))fail('unsafe_store')
   }
   if(created)db.exec('PRAGMA page_size=4096; PRAGMA auto_vacuum=NONE')
   db.exec('PRAGMA trusted_schema=OFF; PRAGMA cache_size=-1024; PRAGMA mmap_size=0; PRAGMA busy_timeout=1000')
   if(write){
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0')
    if(created){
     db.exec('BEGIN IMMEDIATE')
     try{
      // Root 2 identity and its overflow pages are immutable and allocated first.
      for(const sql of catalogSchema)db.exec(sql)
      db.prepare('INSERT INTO identity VALUES (?,?)').run(2,JSON.stringify({project:this.scope.project,source:this.scope.source}))
      db.prepare('INSERT INTO head VALUES (1,NULL,1,?)').run(digest(randomUUID()+randomUUID()))
      db.exec('PRAGMA user_version=2; COMMIT')
     }catch(e){try{db.exec('ROLLBACK')}catch{}throw e}
     const initialized=catalogHeaderSnapshot(loc.path,loc.validate,this.walBudget);initialized.dispose()
    }
    loc.validate();syncChunkDirectory(loc.dir,lstatSync(loc.dir))
   }
   return db
  }catch(e){try{db?.close()}catch{}if(header&&!(e instanceof CatalogError)&&!(e instanceof ChunkHeaderError))fail('unsafe_store');throw e}finally{header?.dispose()}
 }
}
