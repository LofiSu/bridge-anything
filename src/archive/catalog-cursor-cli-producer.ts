import {createHash} from 'node:crypto'
import {constants,closeSync,fstatSync,lstatSync,openSync,opendirSync,readSync,realpathSync,type Stats} from 'node:fs'
import {join,parse,resolve,sep} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {snapshotDatabase,SnapshotError,SourceChanged} from './sqlite-snapshot.ts'
import {parseJsonStream} from './json-stream.ts'
import {clean} from './store.ts'
import type {ArchiveChunkStore,ChunkScope} from './chunk-store.ts'
import type {RecordInput} from './catalog-types.ts'

const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex')
const maxEntries=8192,maxSessions=256,maxBytes=64*1024*1024,maxBlob=2*1024*1024,maxMessages=10000,maxDecoded=32*1024*1024,maxArchives=256
export const cursorCliAdapterVersion='cursor-cli-sqlite-magpie-865726e-1'
type File={path:string;identity:string;size:number}
type Entry={bucket:string;id:string;directory:string;directoryIdentity:string;db:File;wal?:File;meta?:File}
export type CursorCliInventory={root:string;entries:readonly Entry[];fingerprint:string}
const identity=(stat:Stats)=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':')
function directory(path:string){const stat=lstatSync(path)
 if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o022)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw new Error('unsafe Cursor CLI directory')
 return identity(stat)
}
function rootPath(configured:string){const root=resolve(configured);let current=parse(root).root
 for(const part of root.slice(current.length).split(sep).filter(Boolean)){const stat=lstatSync(current)
  if((stat.mode&0o022)!==0&&!(stat.uid===0&&(stat.mode&0o1000)!==0))throw new Error('unsafe Cursor CLI ancestor')
  current=join(current,part);const child=lstatSync(current)
  if(!child.isDirectory()||child.isSymbolicLink())throw new Error('unsafe Cursor CLI ancestor')
 }
 directory(root);if(realpathSync(root)!==root)throw new Error('unsafe Cursor CLI root');return root
}
function list(path:string,budget:{remaining:number},signal?:AbortSignal){const dir=opendirSync(path),items:string[]=[]
 try{for(;;){signal?.throwIfAborted();const item=dir.readSync();if(!item)break;if(--budget.remaining<0)throw new Error('Cursor CLI entry limit');if(item.isSymbolicLink())throw new Error('unsafe Cursor CLI entry');items.push(item.name)}}finally{dir.closeSync()}
 return items
}
function file(path:string,optional=false):File|undefined{let stat:Stats
 try{stat=lstatSync(path)}catch(error){if(optional&&(error as NodeJS.ErrnoException).code==='ENOENT')return;throw error}
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>maxBytes)throw new Error('unsafe Cursor CLI file')
 return {path,identity:identity(stat),size:stat.size}
}
export function cursorCliInventory(configured:string,signal?:AbortSignal):CursorCliInventory{
 const root=rootPath(configured),budget={remaining:maxEntries},entries:Entry[]=[];let total=0
 for(const bucket of list(root,budget,signal)){
  if(!/^[0-9a-fA-F]{32}$/.test(bucket))continue
  const bucketDir=join(root,bucket);directory(bucketDir)
  for(const id of list(bucketDir,budget,signal)){
   if(!/^[A-Za-z0-9_-]{1,256}$/.test(id))continue
   const sessionDir=join(bucketDir,id),directoryIdentity=directory(sessionDir)
   const db=file(join(sessionDir,'store.db'),true);if(!db)continue
   const wal=file(join(sessionDir,'store.db-wal'),true),meta=file(join(sessionDir,'meta.json'),true)
   total+=db.size+(wal?.size??0)+(meta?.size??0)
   if(entries.length>=maxSessions||total>maxBytes)throw new Error('Cursor CLI inventory limit')
   entries.push({bucket,id,directory:sessionDir,directoryIdentity,db,wal,meta})
  }
 }
 entries.sort((a,b)=>a.bucket.localeCompare(b.bucket)||a.id.localeCompare(b.id))
 return {root,entries,fingerprint:hash(JSON.stringify([root,entries]))}
}
function variable(data:Buffer,at:number){let value=0,shift=0
 for(let i=0;i<10&&at+i<data.length;i++){const byte=data[at+i]!;value+=(byte&127)*2**shift;if(!Number.isSafeInteger(value))throw new Error('invalid Cursor CLI protobuf');if(!(byte&128))return {value,next:at+i+1};shift+=7}
 throw new Error('invalid Cursor CLI protobuf')
}
function fields(data:Buffer,number:number):Buffer[]{const result:Buffer[]=[];let at=0,steps=0
 while(at<data.length){if(++steps>maxMessages*2)throw new Error('Cursor CLI protobuf limit');const key=variable(data,at);at=key.next;const wire=key.value&7,id=Math.floor(key.value/8)
  if(wire===0){at=variable(data,at).next;continue}
  if(wire===1){at+=8}
  else if(wire===5){at+=4}
  else if(wire===2){const length=variable(data,at);at=length.next;if(length.value>maxBlob||at+length.value>data.length)throw new Error('invalid Cursor CLI protobuf');if(id===number)result.push(data.subarray(at,at+length.value));at+=length.value}
  else throw new Error('invalid Cursor CLI protobuf')
  if(at>data.length)throw new Error('invalid Cursor CLI protobuf')
 }
 return result
}
function depth(value:unknown){const pending=[{value,level:0}];let seen=0
 while(pending.length){const item=pending.pop()!;if(++seen>200000||item.level>64)throw new Error('invalid Cursor CLI JSON depth');if(item.value&&typeof item.value==='object')for(const child of Object.values(item.value))pending.push({value:child,level:item.level+1})}
}
function scrub(value:unknown):unknown{
 if(Array.isArray(value))return value.map(scrub)
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>{
  if(['input','arguments','args','output','result','toolResult'].includes(key)&&typeof item==='string'){
   try{const parsed=JSON.parse(item) as unknown;depth(parsed);return [key,parsed&&typeof parsed==='object'?clean(scrub(parsed)):'[REDACTED OPAQUE TOOL VALUE]']}
   catch{return [key,'[REDACTED OPAQUE TOOL VALUE]']}
  }
  return [key,scrub(item)]
 }))
 return value
}
type Row=Record<string,unknown>
const object=(v:unknown):Row=>{if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('invalid Cursor CLI JSON');return v as Row}
function text(value:unknown){if(typeof value==='string')return value
 if(!Array.isArray(value))return ''
 return value.map(part=>{const item=object(part);if((item.type==='text'||item.type==='reasoning')&&typeof item.text==='string')return item.text;if(item.type==='tool-call'&&typeof item.toolName==='string')return `[tool_call ${item.toolName}]`;if(item.type==='tool-result')return '[tool_result]';return ''}).filter(Boolean).join('\n')
}
function userText(value:string){const queries=[...value.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)].map(match=>match[1]!.trim()).filter(Boolean);return queries.length?queries.join('\n'):value}
function decode(data:Uint8Array){try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)}catch{throw new Error('invalid Cursor CLI UTF-8')}}
function sourceIdentity(path:string){try{return identity(lstatSync(path))}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')throw new Error('Cursor CLI source changed');throw error}}
function readSidecar(entry:Entry){const side=entry.meta!
 try{return readSidecarChecked(entry,side)}catch(error){if(['ENOENT','ELOOP','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))throw new Error('Cursor CLI source changed');throw error}
}
function readSidecarChecked(entry:Entry,side:File){const before=lstatSync(side.path)
 if(!before.isFile()||before.isSymbolicLink()||identity(before)!==side.identity||before.size>1024*1024)throw new Error('Cursor CLI source changed')
 const fd=openSync(side.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{const opened=fstatSync(fd);if(identity(opened)!==side.identity)throw new Error('Cursor CLI source changed')
  const data=Buffer.alloc(opened.size)
  for(let offset=0;offset<data.length;){const n=readSync(fd,data,offset,data.length-offset,offset);if(!n)throw new Error('Cursor CLI source changed');offset+=n}
  if(identity(fstatSync(fd))!==side.identity||identity(lstatSync(side.path))!==side.identity||directory(entry.directory)!==entry.directoryIdentity)throw new Error('Cursor CLI source changed')
  return data
 }finally{closeSync(fd)}
}
function load(entry:Entry,signal?:AbortSignal){const before=[entry.db,entry.wal,entry.meta].map(item=>item&&sourceIdentity(item.path))
 if(directory(entry.directory)!==entry.directoryIdentity||before[0]!==entry.db.identity||before[1]!==entry.wal?.identity||before[2]!==entry.meta?.identity)throw new Error('Cursor CLI source changed')
 return snapshotDatabase(entry.directory,'store.db',{maxBytes:maxBytes,signal}).then(async snapshot=>{
  try{const db=new DatabaseSync(snapshot.path,{readOnly:true})
   try{db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY')
    if(db.prepare('PRAGMA quick_check(1)').get()?.quick_check!=='ok')throw new Error('invalid Cursor CLI SQLite')
    for(const [table,columns] of [['meta',['key','value']],['blobs',['id','data']]] as const){
     if(db.prepare('SELECT type FROM sqlite_master WHERE name=?').get(table)?.type!=='table')throw new Error('invalid Cursor CLI SQLite')
     const present=new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row=>String(row.name)))
     if(columns.some(column=>!present.has(column)))throw new Error('invalid Cursor CLI SQLite')
    }
    const metaBytes=Number(db.prepare("SELECT length(CAST(value AS BLOB)) AS n FROM meta WHERE key='0'").get()?.n)
    if(!Number.isSafeInteger(metaBytes)||metaBytes>1024*1024)throw new Error('invalid Cursor CLI meta')
    const cell=db.prepare("SELECT value FROM meta WHERE key='0'").get()?.value
    if(typeof cell!=='string'&&!(cell instanceof Uint8Array))throw new Error('invalid Cursor CLI meta')
    let rawMeta=typeof cell==='string'?cell:decode(cell);if(!rawMeta.trimStart().startsWith('{')){if(!/^(?:[0-9a-fA-F]{2})+$/.test(rawMeta))throw new Error('invalid Cursor CLI meta');rawMeta=decode(Buffer.from(rawMeta,'hex'))}
    const meta=object(JSON.parse(rawMeta) as unknown);depth(meta)
    const root=meta.latestRootBlobId;if(typeof root!=='string'||!/^[0-9a-fA-F]{64}$/.test(root))throw new Error('invalid Cursor CLI root')
    let decodedBytes=0
    const blob=(id:Buffer)=>{const hex=id.toString('hex');if(id.length!==32)throw new Error('invalid Cursor CLI blob ID')
     const size=Number(db.prepare('SELECT length(data) AS n FROM blobs WHERE id=?').get(hex)?.n)
     if(!Number.isSafeInteger(size)||size>maxBlob)throw new Error('invalid Cursor CLI blob')
     decodedBytes+=size;if(decodedBytes>maxDecoded)throw new Error('Cursor CLI decoded byte limit')
     const value=db.prepare('SELECT data FROM blobs WHERE id=?').get(hex)?.data
     if(!(value instanceof Uint8Array)||value.length>maxBlob||hash(value)!==hex)throw new Error('invalid Cursor CLI blob');return Buffer.from(value)}
    const state=blob(Buffer.from(root,'hex')),ids:Buffer[]=[],archives=fields(state,13),own=fields(state,1)
    if(archives.length>maxArchives||own.length>maxMessages)throw new Error('Cursor CLI reference limit')
    for(const archive of archives){signal?.throwIfAborted();const archived=fields(blob(archive),1);if(ids.length+archived.length+own.length>maxMessages)throw new Error('Cursor CLI message limit');ids.push(...archived)}
    ids.push(...own)
    const occurrences=new Map<string,number>()
    const messages=ids.map(id=>{signal?.throwIfAborted();if(id.length!==32)throw new Error('invalid Cursor CLI message ID');const row=object(JSON.parse(decode(blob(id))) as unknown);depth(row)
     if(typeof row.role!=='string'||row.role.length>256)throw new Error('invalid Cursor CLI role')
     const body=text(row.content);if(Buffer.byteLength(body)>1024*1024)throw new Error('Cursor CLI message limit')
     const nativeId=id.toString('hex'),occurrence=occurrences.get(nativeId)??0;occurrences.set(nativeId,occurrence+1)
     return {id:occurrence?`${nativeId}:${occurrence}`:nativeId,role:row.role,body:row.role==='user'?userText(body):body,raw:clean(scrub(row))}
    })
    let sidecar:unknown
    if(entry.meta){const data=readSidecar(entry);sidecar=JSON.parse(decode(data)) as unknown;depth(sidecar)}
    if(directory(entry.directory)!==entry.directoryIdentity)throw new Error('Cursor CLI source changed')
    const title=(sidecar&&typeof sidecar==='object'&&typeof (sidecar as Row).title==='string'?(sidecar as Row).title:meta.name) as unknown
    return {title:typeof title==='string'&&title!=='New Agent'?title.slice(0,256):entry.id,meta:clean(scrub({meta,sidecar,source:`${entry.bucket}/${entry.id}`,rootBlobId:root,archiveBlobIds:archives.map(id=>id.toString('hex')),activeMessageIds:own.map(id=>id.toString('hex')),originalBytesRetained:false})),messages}
   }finally{db.close()}
  }finally{await snapshot.dispose()}
 })
}
async function* rawBytes(value:unknown){const data=Buffer.from(JSON.stringify(value));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id}
async function* textBytes(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
export async function* cursorCliRecords(inventory:CursorCliInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 for(let i=start;i<end;i++){
  signal?.throwIfAborted();const entry=inventory.entries[i]!,id=`${entry.bucket}/${entry.id}`
  let session:Awaited<ReturnType<typeof load>>
  try{session=await load(entry,signal)}catch(error){if(signal?.aborted||!(error instanceof Error)||(error instanceof SnapshotError&&!(error instanceof SourceChanged)))throw error
   yield {type:'failure',code:'invalid_cursor_cli_session',record:id};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.entries.length};continue}
  yield {type:'conversation',id,title:session.title,raw:await raw(chunks,scope,session.meta,signal)}
  for(const message of session.messages){yield {type:'message',conversation:id,id:message.id,role:message.role,timestamp:null,content:(await chunks.putText(scope,textBytes(message.body),{signal})).id,raw:await raw(chunks,scope,message.raw,signal)}}
  yield {type:'missing',capability:'attachments',code:'cursor_cli_external_media_not_copied'}
  yield {type:'conversation-end',id,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.entries.length}
 }
 if(!inventory.entries.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
