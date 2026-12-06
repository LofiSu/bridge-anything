import {createHash} from 'node:crypto'
import {lstatSync,realpathSync} from 'node:fs'
import {join,parse,resolve,sep} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {snapshotDatabase,type DatabaseSnapshot,SnapshotError} from './sqlite-snapshot.ts'
import {parseJsonStream} from './json-stream.ts'
import {clean} from './store.ts'
import type {ArchiveChunkStore,ChunkScope} from './chunk-store.ts'
import type {RecordInput} from './catalog-types.ts'

const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex')
const maxDatabase=8*1024*1024*1024,maxSessions=4096,maxHeaders=10000,maxCell=2*1024*1024,maxConversation=32*1024*1024
export const cursorEditorAdapterVersion='cursor-editor-sqlite-magpie-865726e-1'
type Entry={id:string;key:string;size:number}
export type CursorEditorInventory={root:string;snapshot:DatabaseSnapshot;db:DatabaseSync;entries:readonly Entry[];fingerprint:string;close():Promise<void>}
function rootPath(configured:string){const root=resolve(configured);let current=parse(root).root
 for(const part of root.slice(current.length).split(sep).filter(Boolean)){const stat=lstatSync(current)
  if((stat.mode&0o022)!==0&&!(stat.uid===0&&(stat.mode&0o1000)!==0))throw new Error('unsafe Cursor editor ancestor')
  current=join(current,part);const child=lstatSync(current)
  if(!child.isDirectory()||child.isSymbolicLink())throw new Error('unsafe Cursor editor ancestor')
 }
 const stat=lstatSync(root);if((stat.mode&0o077)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw new Error('Cursor editor root must be private')
 if(realpathSync(root)!==root)throw new Error('unsafe Cursor editor root');return root
}
function depth(value:unknown){const pending=[{value,level:0}];let seen=0
 while(pending.length){const item=pending.pop()!;if(++seen>200000||item.level>64)throw new Error('invalid Cursor editor JSON depth');if(item.value&&typeof item.value==='object')for(const child of Object.values(item.value))pending.push({value:child,level:item.level+1})}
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
const object=(value:unknown):Row=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('invalid Cursor editor JSON');return value as Row}
function parseCell(value:unknown){if(!(value instanceof Uint8Array)||value.length>maxCell)throw new Error('invalid Cursor editor cell')
 let parsed:unknown;try{parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(value)) as unknown}catch{throw new Error('invalid Cursor editor JSON')}
 depth(parsed);return object(parsed)
}
function timestamp(value:unknown){if(typeof value==='string'){const ms=Date.parse(value);return Number.isFinite(ms)?new Date(ms).toISOString():null}
 if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=8640000000000000)return new Date(value).toISOString()
 return null
}
function userText(value:string){const queries=[...value.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)].map(match=>match[1]!.trim()).filter(Boolean);return queries.length?queries.join('\n'):value}
function columns(db:DatabaseSync){if(db.prepare("SELECT type FROM sqlite_master WHERE name='cursorDiskKV'").get()?.type!=='table')throw new Error('invalid Cursor editor SQLite')
 const names=new Set(db.prepare('PRAGMA table_info(cursorDiskKV)').all().map(row=>String(row.name)))
 if(!names.has('key')||!names.has('value'))throw new Error('invalid Cursor editor SQLite')
}
export async function cursorEditorInventory(configured:string,signal?:AbortSignal):Promise<CursorEditorInventory>{
 const root=rootPath(configured),snapshot=await snapshotDatabase(root,'state.vscdb',{maxBytes:maxDatabase,signal})
 let db:DatabaseSync|undefined
 try{
  if(rootPath(configured)!==root)throw new Error('Cursor editor root changed')
  db=new DatabaseSync(snapshot.path,{readOnly:true})
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY')
  columns(db)
  const total=Number(db.prepare("SELECT count(*) AS n FROM cursorDiskKV WHERE key >= 'composerData:' AND key < 'composerData;'").get()!.n)
  if(!Number.isSafeInteger(total)||total>maxSessions)throw new Error('Cursor editor session limit')
  const entries:Entry[]=[]
  for(const row of db.prepare("SELECT key,length(CAST(value AS BLOB)) AS size FROM cursorDiskKV WHERE key >= 'composerData:' AND key < 'composerData;' ORDER BY key").iterate()){
   signal?.throwIfAborted();const key=row.key,size=Number(row.size)
   if(typeof key!=='string'||!/^composerData:[A-Za-z0-9_-]{1,256}$/.test(key)||!Number.isSafeInteger(size)||size<0)throw new Error('invalid Cursor editor key')
   entries.push({id:key.slice('composerData:'.length),key,size})
  }
  const fingerprint=hash(JSON.stringify([root,snapshot.revision,entries]))
  let closed=false
  return {root,snapshot,db,entries,fingerprint,close:async()=>{if(closed)return;closed=true;try{db!.close()}finally{await snapshot.dispose()}}}
 }catch(error){try{db?.close()}finally{await snapshot.dispose()}throw error}
}
function readSession(inventory:CursorEditorInventory,entry:Entry){const {db}=inventory
 if(entry.size>maxCell)throw new Error('Cursor editor cell limit')
 const rawMeta=db.prepare('SELECT CAST(value AS BLOB) AS value FROM cursorDiskKV WHERE key=?').get(entry.key)?.value
 const meta=parseCell(rawMeta)
 if(meta.composerId!==entry.id)throw new Error('invalid Cursor editor composer ID')
 const headers=meta.fullConversationHeadersOnly
 if(!Array.isArray(headers)||headers.length>maxHeaders)throw new Error('invalid Cursor editor headers')
 const messages:{id:string;role:string;text:string;timestamp:string|null;raw:unknown}[]=[],seen=new Set<string>();let bytes=entry.size
 for(const item of headers){const header=object(item),id=header.bubbleId
  if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(id)||seen.has(id))throw new Error('invalid Cursor editor bubble ID')
  seen.add(id);const key=`bubbleId:${entry.id}:${id}`
  const size=Number(db.prepare('SELECT length(CAST(value AS BLOB)) AS n FROM cursorDiskKV WHERE key=?').get(key)?.n)
  if(!Number.isSafeInteger(size)||size<0||size>maxCell||bytes+size>maxConversation)throw new Error('Cursor editor bubble limit')
  bytes+=size;const bubble=parseCell(db.prepare('SELECT CAST(value AS BLOB) AS value FROM cursorDiskKV WHERE key=?').get(key)?.value)
  const role=bubble.type===1?'user':bubble.type===2?'assistant':typeof bubble.type==='number'?'other':''
  if(!role||typeof bubble.text!=='string'||Buffer.byteLength(bubble.text)>1024*1024)throw new Error('invalid Cursor editor bubble')
  messages.push({id,role,text:role==='user'?userText(bubble.text):bubble.text,timestamp:timestamp(bubble.createdAt),raw:clean(scrub(bubble))})
 }
 const title=typeof meta.name==='string'&&meta.name!=='New Agent'?meta.name.slice(0,256):messages.find(item=>item.role==='user'&&item.text.trim())?.text.trim().slice(0,256)??entry.id
 return {title,raw:clean(scrub({format:'cursor-editor-sqlite',meta,originalBytesRetained:false})),messages}
}
async function* rawBytes(value:unknown){const data=Buffer.from(JSON.stringify(value));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id}
async function* textBytes(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
export async function* cursorEditorRecords(inventory:CursorEditorInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 for(let i=start;i<end;i++){
  signal?.throwIfAborted();const entry=inventory.entries[i]!
  let session:ReturnType<typeof readSession>
  try{session=readSession(inventory,entry)}catch(error){if(signal?.aborted||!(error instanceof Error)||error instanceof SnapshotError)throw error
   yield {type:'failure',code:'invalid_cursor_editor_session',record:entry.id};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.entries.length};continue}
  yield {type:'conversation',id:entry.id,title:session.title,raw:await raw(chunks,scope,session.raw,signal)}
  for(const message of session.messages){yield {type:'message',conversation:entry.id,id:message.id,role:message.role,timestamp:message.timestamp,content:(await chunks.putText(scope,textBytes(message.text),{signal})).id,raw:await raw(chunks,scope,message.raw,signal)}}
  yield {type:'missing',capability:'attachments',code:'cursor_editor_external_media_not_copied'}
  yield {type:'conversation-end',id:entry.id,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.entries.length}
 }
 if(!inventory.entries.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
