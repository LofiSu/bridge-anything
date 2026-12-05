import {createHash} from 'node:crypto'
import {lstatSync,realpathSync} from 'node:fs'
import {join,parse,resolve,sep} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {snapshotDatabase,type DatabaseSnapshot} from './sqlite-snapshot.ts'
import {parseJsonStream} from './json-stream.ts'
import {ChunkStoreError,type ArchiveChunkStore,type ChunkScope} from './chunk-store.ts'
import {CatalogAttachmentStore} from './catalog-attachments.ts'
import type {ExistingAttachment,RecordInput} from './catalog-types.ts'
import {clean} from './store.ts'

const hash=(v:Uint8Array|string)=>createHash('sha256').update(v).digest('hex')
const maxDatabase=64*1024*1024,maxSessions=256,maxMessages=10000,maxParts=256,maxPartsBytes=2*1024*1024,maxConversationBytes=32*1024*1024
const sessionRequired=['id','parent_session_id','title','message_count','prompt_tokens','completion_tokens','cost','updated_at','created_at'] as const
const sessionOptional=['summary_message_id','todos','channel'] as const
const messageRequired=['id','session_id','role','parts','model','created_at','updated_at','finished_at'] as const
const messageOptional=['provider','is_summary_message','prism_model_id','prism_model_name','prism_hypercredit_savings','prism_dollar_savings','model_name','prism_model_effort_id','prism_model_effort_name'] as const
const sessionText=new Set(['id','parent_session_id','title','summary_message_id','todos','channel'])
const messageText=new Set(['id','session_id','role','parts','model','provider','prism_model_id','prism_model_name','model_name','prism_model_effort_id','prism_model_effort_name'])
function safeRaw(value:unknown):unknown{
 if(Array.isArray(value))return value.map(safeRaw)
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,entry])=>[key,/^(signature|thought_signature|responses_data)$/i.test(key)?'[REDACTED]':safeRaw(entry)]))
 return value
}
type Row=Record<string,unknown>
const object=(v:unknown):Row=>{if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('invalid Crush SQLite object');return v as Row}
const valid=(v:unknown,max=4096):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&!v.includes('\0')&&Buffer.from(v).toString('utf8')===v
const date=(v:unknown)=>{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<0||v>8640000000000/1000)throw new Error('invalid Crush timestamp');return new Date(v*1000).toISOString()}
function rootPath(root:string){const path=resolve(root);let current=parse(path).root
 for(const part of path.slice(current.length).split(sep).filter(Boolean)){const parent=lstatSync(current);if((parent.mode&0o022)!==0&&!(parent.uid===0&&(parent.mode&0o1000)!==0))throw new Error('unsafe Crush SQLite parent');current=join(current,part);const s=lstatSync(current);if(!s.isDirectory()||s.isSymbolicLink())throw new Error('unsafe Crush SQLite root')}
 const source=lstatSync(path);if((source.mode&0o077)!==0||typeof process.getuid==='function'&&source.uid!==process.getuid())throw new Error('Crush SQLite root must be private and owned')
 const canonical=realpathSync(path);if(canonical!==path)throw new Error('unsafe Crush SQLite root');return canonical}
function columns(db:DatabaseSync,table:'sessions'|'messages'){
 if(db.prepare('SELECT type FROM sqlite_master WHERE name=?').get(table)?.type!=='table')throw new Error('unsupported Crush SQLite schema')
 return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row=>String(row.name)))
}
function selection(fields:readonly string[],text:Set<string>){return fields.map(field=>text.has(field)?`CASE WHEN typeof("${field}")='text' THEN CAST("${field}" AS BLOB) ELSE "${field}" END AS "${field}"`:`"${field}"`).join(',')}
function decode(row:Row,fields:readonly string[],text:Set<string>){const result:Row={}
 for(const field of fields){const value=row[field]
  if(value===null){result[field]=null;continue}
  if(text.has(field)){
   if(!(value instanceof Uint8Array))throw new Error('invalid Crush SQLite TEXT')
   const decoded=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(value)
   if(!Buffer.from(decoded).equals(Buffer.from(value)))throw new Error('invalid Crush SQLite UTF-8')
   result[field]=decoded
  }else if(typeof value==='number'&&Number.isFinite(value))result[field]=value
  else throw new Error('invalid Crush SQLite scalar')
 }
 return result
}
export const crushSqliteAdapterVersion='crush-9bf5585-sqlite-physical-1'
export type CrushSqliteInventory={root:string;snapshot:DatabaseSnapshot;db:DatabaseSync;ids:readonly string[];fingerprint:string;sessionFields:readonly string[];messageFields:readonly string[];close():Promise<void>}
export async function crushSqliteInventory(configuredRoot:string,signal?:AbortSignal):Promise<CrushSqliteInventory>{
 const root=rootPath(configuredRoot),snapshot=await snapshotDatabase(root,'crush.db',{maxBytes:maxDatabase,signal})
 let db:DatabaseSync|undefined
 try{
  if(rootPath(configuredRoot)!==root)throw new Error('Crush SQLite root changed')
  db=new DatabaseSync(snapshot.path,{readOnly:true})
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY')
  if(db.prepare('PRAGMA quick_check(1)').get()?.quick_check!=='ok')throw new Error('invalid Crush SQLite integrity')
  const sc=columns(db,'sessions'),mc=columns(db,'messages')
  if(sessionRequired.some(field=>!sc.has(field))||messageRequired.some(field=>!mc.has(field)))throw new Error('unsupported Crush SQLite schema')
  const sessionFields=[...sessionRequired,...sessionOptional.filter(field=>sc.has(field))]
  const messageFields=[...messageRequired,...messageOptional.filter(field=>mc.has(field))]
  const total=Number(db.prepare('SELECT count(*) AS n FROM sessions').get()!.n)
  if(!Number.isSafeInteger(total)||total>maxSessions)throw new Error('Crush SQLite session limit')
  const ids=db.prepare('SELECT CASE WHEN typeof(id)=\'text\' THEN CAST(id AS BLOB) ELSE id END AS id FROM sessions ORDER BY CAST(id AS BLOB)').all().map(row=>{
   const value=row.id;if(!(value instanceof Uint8Array))throw new Error('invalid Crush SQLite ID')
   const id=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(value)
   if(!valid(id,256)||!Buffer.from(id).equals(Buffer.from(value)))throw new Error('invalid Crush SQLite ID')
   return id
  })
  const fingerprint=hash(JSON.stringify([root,snapshot.revision,ids]))
  let closed=false
  return {root,snapshot,db,ids,fingerprint,sessionFields,messageFields,close:async()=>{if(closed)return;closed=true;try{db!.close()}finally{await snapshot.dispose()}}}
 }catch(error){try{db?.close()}finally{await snapshot.dispose()}throw error}
}
type Media={id:string;fileName:string;data:Buffer}
type Message={id:string;role:string;timestamp:string;content:string;raw:unknown;media:Media[];missing:boolean}
function parseParts(value:string,messageId:string){const parts=JSON.parse(value) as unknown
 if(!Array.isArray(parts)||parts.length>maxParts)throw new Error('invalid Crush SQLite parts')
 const text:string[]=[],media:Media[]=[];let missing=false
 for(const [index,item] of parts.entries()){
  const part=object(item),type=part.type,data=object(part.data)
  if(!valid(type,256))throw new Error('invalid Crush SQLite part type')
  if(type==='text'){if(typeof data.text!=='string')throw new Error('invalid Crush text');text.push(data.text)}
  else if(type==='reasoning'){if(typeof data.thinking!=='string')throw new Error('invalid Crush reasoning');text.push(data.thinking)}
  else if(type==='tool_call'){if(typeof data.name!=='string'||typeof data.input!=='string')throw new Error('invalid Crush tool call');text.push(data.name);try{data.input=JSON.stringify(clean(JSON.parse(data.input)))}catch{data.input='[REDACTED OPAQUE INPUT]'}}
  else if(type==='tool_result'){if(typeof data.content!=='string')throw new Error('invalid Crush tool result');text.push(data.content);if(data.data)missing=true}
  else if(type==='shell_command'){if(typeof data.command!=='string'||typeof data.output!=='string')throw new Error('invalid Crush shell command');text.push(`${data.command}\n${data.output}`)}
  else if(type==='sub_agent_report'){if(typeof data.output!=='string')throw new Error('invalid Crush subagent report');text.push(data.output)}
  else if(type==='image_url')missing=true
  else if(type==='binary'){
   if(typeof data.Data!=='string'||!/^([A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data.Data)||data.Data.length>4*1024*1024)throw new Error('invalid Crush binary')
   const decoded=Buffer.from(data.Data,'base64');if(decoded.toString('base64')!==data.Data||decoded.length>1024*1024)throw new Error('invalid Crush binary')
   const candidate=typeof data.Path==='string'?data.Path.split(/[\\/]/).at(-1):undefined
   const fileName=candidate&&valid(candidate,128)&&candidate!=='.'&&candidate!=='..'?candidate:`binary-${index}`
   media.push({id:`${messageId}:part:${index}`,fileName,data:decoded})
  }
 }
 const content=text.join('\n');if(Buffer.byteLength(content)>1048576)throw new Error('Crush text limit')
 return {content,media,missing,parts}
}
function readSession(inventory:CrushSqliteInventory,id:string){const {db,sessionFields,messageFields}=inventory
 const idBytes=Buffer.from(id)
 const sessionRow=db.prepare(`SELECT ${selection(sessionFields,sessionText)} FROM sessions WHERE CAST(id AS BLOB)=?`).get(idBytes)
 if(!sessionRow)throw new Error('missing Crush SQLite session')
 const session=decode(sessionRow,sessionFields,sessionText)
 if(session.id!==id||!valid(session.title,4096))throw new Error('invalid Crush SQLite session')
 const stats=db.prepare('SELECT count(*) AS n,coalesce(sum(length(CAST(parts AS BLOB))),0) AS bytes,max(length(CAST(parts AS BLOB))) AS maxPartBytes FROM messages WHERE CAST(session_id AS BLOB)=?').get(idBytes)!
 if(Number(stats.n)>maxMessages||Number(stats.bytes)>maxConversationBytes||Number(stats.maxPartBytes??0)>maxPartsBytes)throw new Error('Crush SQLite message limit')
 const messages:Message[]=[],seen=new Set<string>()
 for(const row of db.prepare(`SELECT ${selection(messageFields,messageText)} FROM messages WHERE CAST(session_id AS BLOB)=? ORDER BY created_at,rowid`).iterate(idBytes)){
  const message=decode(row,messageFields,messageText)
  if(!valid(message.id,256)||seen.has(message.id)||message.session_id!==id||!valid(message.role,256)||typeof message.parts!=='string')throw new Error('invalid Crush SQLite message')
  seen.add(message.id);const parsed=parseParts(message.parts,message.id)
  messages.push({id:message.id,role:message.role,timestamp:date(message.created_at),content:parsed.content,raw:clean(safeRaw({...message,parts:parsed.parts})),media:parsed.media,missing:parsed.missing})
 }
 return {id,title:session.title as string,raw:clean({format:'crush-sqlite',sourceDatabase:'crush.db',session,order:'created_at,rowid; equal-second native order ambiguous',originalBytesRetained:false}),messages}
}
async function* rawBytes(value:unknown){const data=Buffer.from(JSON.stringify(value));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id}
async function* textChunks(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
async function* binaryChunks(value:Buffer){for(let i=0;i<value.length;i+=65536)yield value.subarray(i,i+65536)}
export async function* crushSqliteRecords(inventory:CrushSqliteInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,attachments:CatalogAttachmentStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 for(let i=start;i<end;i++){
  signal?.throwIfAborted();const id=inventory.ids[i]!
  let session:ReturnType<typeof readSession>
  try{session=readSession(inventory,id)}catch(error){if(!(error instanceof SyntaxError)&&!(error instanceof Error&&/^(invalid Crush|Crush .*limit|missing Crush)/.test(error.message)))throw error;yield {type:'failure',code:'invalid_crush_sqlite_session',record:id};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.ids.length};continue}
  let convRaw:string,sealed:{content:string;raw:string;attachments:ExistingAttachment[];missing:boolean}[]
  try{convRaw=await raw(chunks,scope,session.raw,signal);sealed=[]
   for(const message of session.messages){signal?.throwIfAborted();const refs:ExistingAttachment[]=[]
    for(const media of message.media){const descriptor={id:media.id,fileName:media.fileName,sha256:hash(media.data),size:media.data.length}
     await attachments.put(scope,descriptor,binaryChunks(media.data),signal);refs.push(descriptor)}
    sealed.push({content:(await chunks.putText(scope,textChunks(message.content),{signal})).id,raw:await raw(chunks,scope,message.raw,signal),attachments:refs,missing:message.missing})}
  }catch(error){if(!(error instanceof ChunkStoreError)||!['invalid_json','invalid_input','budget_exceeded'].includes(error.code))throw error
   yield {type:'failure',code:'invalid_crush_sqlite_raw',record:id};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.ids.length};continue}
  yield {type:'conversation',id:session.id,title:session.title,raw:convRaw}
  for(const [j,message] of session.messages.entries()){if(sealed[j]!.missing)yield {type:'missing',capability:'attachments',code:'crush_external_media_not_copied'}
   yield {type:'message',conversation:session.id,id:message.id,role:message.role,timestamp:message.timestamp,content:sealed[j]!.content,raw:sealed[j]!.raw,attachments:sealed[j]!.attachments}}
  yield {type:'conversation-end',id:session.id,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.ids.length}
 }
 if(!inventory.ids.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
