import {createHash} from 'node:crypto'
import {constants,type Stats} from 'node:fs'
import {lstat,open,opendir} from 'node:fs/promises'
import {isAbsolute,join,parse,resolve,sep} from 'node:path'
import {parseJsonStream} from './json-stream.ts'
import {clean} from './credential-fields.ts'
import {type ArchiveChunkStore,type ChunkScope} from './chunk-store.ts'
import {CatalogAttachmentStore} from './catalog-attachments.ts'
import type {ExistingAttachment,RecordInput} from './catalog-types.ts'

const digest=(data:Uint8Array|string)=>createHash('sha256').update(data).digest('hex')
const maxWire=32*1024*1024,maxBlob=8*1024*1024,maxTotal=128*1024*1024,maxEntries=8192,maxLines=20000
const maxHeader=16*1024
const sessionFile=/^[0-9a-f-]{32,36}\.jsonl$/i
const recordId=/^[A-Za-z0-9_-]{1,128}$/
const identity=(stat:Stats)=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':')
type File={relative:string;size:number;identity:string;failure?:{code:string;record:string}}
export const qwenCodeAdapterVersion='qwen-code-local-ca374af-3'
async function sourceRead<T>(read:()=>Promise<T>):Promise<T>{
 try{return await read()}catch(error){
  if(error instanceof Error&&'code' in error&&typeof error.code==='string'&&/^E[A-Z0-9]+$/.test(error.code))throw new Error('Qwen Code source unavailable')
  throw error
 }
}
async function directory(path:string){const stat=await lstat(path)
 if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o022)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw new Error('unsafe Qwen Code directory')
 return identity(stat)
}
async function rootPath(configured:string){const root=resolve(configured);let current=parse(root).root
 for(const part of root.slice(current.length).split(sep).filter(Boolean)){const parent=await lstat(current)
  if(typeof process.getuid==='function'&&parent.uid!==0&&parent.uid!==process.getuid())throw new Error('unsafe Qwen Code ancestor owner')
  if((parent.mode&0o022)!==0&&!(parent.uid===0&&(parent.mode&0o1000)!==0))throw new Error('unsafe Qwen Code ancestor')
  current=join(current,part);const child=await lstat(current)
  if(!child.isDirectory()||child.isSymbolicLink())throw new Error('unsafe Qwen Code ancestor')
 }
 await directory(root);return root
}
async function read(root:string,file:File,limit:number,signal?:AbortSignal):Promise<Buffer>{
 await rootPath(root)
 const parent=join(root,'chats'),rootId=await directory(root),parentId=await directory(parent)
 const path=join(root,file.relative),before=await lstat(path)
 if(!before.isFile()||before.nlink!==1||typeof process.getuid==='function'&&before.uid!==process.getuid()||identity(before)!==file.identity)throw new Error('Qwen Code source changed or unsafe')
 const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{const opened=await fd.stat();if(identity(opened)!==identity(before))throw new Error('Qwen Code source changed')
  const data=Buffer.alloc(Math.min(opened.size,limit))
  for(let at=0;at<data.length;){signal?.throwIfAborted();const {bytesRead:count}=await fd.read(data,at,Math.min(256*1024,data.length-at),at);if(!count)throw new Error('Qwen Code source changed');at+=count}
  if(identity(await fd.stat())!==identity(opened)||identity(await lstat(path))!==identity(opened)||
     await directory(parent)!==parentId||await directory(root)!==rootId)throw new Error('Qwen Code source changed')
  return data
 }finally{await fd.close()}
}

function workspacePath(value:unknown){
 return typeof value==='string'&&value.length<=4096&&!value.includes('\0')&&isAbsolute(value)?resolve(value):undefined
}

// The writer puts cwd before the potentially large message body. Verify the
// full first record again before importing anything from this file.
async function headerWorkspace(data:Buffer,signal?:AbortSignal){
 const newline=data.indexOf(10)
 const head=newline<0?data:data.subarray(0,newline)
 let depth=0,key='',value=''
 try{
  for await(const token of parseJsonStream(bytes(head),{signal})){
   if(token.kind==='object-start'||token.kind==='array-start')depth++
   if(token.kind==='object-end'||token.kind==='array-end')depth--
   if(depth!==1)continue
   if(token.kind==='key')key=token.value
   if(key!=='cwd')continue
   if(token.kind==='string-chunk')value+=token.value
   if(token.kind==='string-end')return workspacePath(value)
  }
 }catch{signal?.throwIfAborted()}
 return undefined
}

export function qwenCodeInventory(configured:string,configuredWorkspace:string,signal?:AbortSignal){
 return sourceRead(()=>scanInventory(configured,configuredWorkspace,signal))
}
async function scanInventory(configured:string,configuredWorkspace:string,signal?:AbortSignal){
 const workspace=workspacePath(configuredWorkspace)
 if(!workspace)throw new Error('Qwen Code requires an absolute workspace path')
 const root=await rootPath(configured),files:File[]=[]
 const chats=join(root,'chats'),directoryId=await directory(chats)
 const handle=await opendir(chats)
 let visited=0
 try{
  for(let entry=await handle.read();entry;entry=await handle.read()){
   signal?.throwIfAborted()
   if(++visited>maxEntries)throw new Error('Qwen Code directory entry limit')
   if(!sessionFile.test(entry.name))continue
   const relative='chats/'+entry.name,stat=await lstat(join(root,relative))
   if(!stat.isFile())throw new Error('unsafe Qwen Code transcript')
   files.push({relative,size:stat.size,identity:identity(stat)})
  }
 }finally{await handle.close()}
 if(await directory(chats)!==directoryId)throw new Error('Qwen Code source changed')
 files.sort((a,b)=>a.relative<b.relative?-1:a.relative>b.relative?1:0)
 return {root,workspace,files,fingerprint:digest(JSON.stringify([root,workspace,files]))}
}

type DiskInventory=Awaited<ReturnType<typeof qwenCodeInventory>>
async function selectWorkspaces(inventory:DiskInventory,signal?:AbortSignal){
 let selection=''
 for(const file of inventory.files){
  signal?.throwIfAborted()
  try{
   const workspace=await headerWorkspace(await read(inventory.root,file,maxHeader,signal),signal)
   selection+=workspace===undefined?'U':workspace===inventory.workspace?'W':'F'
  }catch(error){
   if(!error||typeof error!=='object'||!('code' in error)||!['EACCES','EPERM'].includes(String(error.code)))throw error
   selection+='R'
  }
 }
 return selection
}

// Keep the private workspace selection in the checkpoint. Metadata alone
// identifies an unchanged inventory on later CLI or MCP calls.
export async function qwenCodePage(inventory:DiskInventory,checkpoint?:string,signal?:AbortSignal){
 let selection:string,start=0
 if(checkpoint===undefined){
  selection=await sourceRead(()=>selectWorkspaces(inventory,signal))
 }else{
  const fields=/^(\d+):([UFWR]*)$/.exec(checkpoint)
  if(!fields||fields[2]!.length!==inventory.files.length)throw new Error('invalid Qwen Code checkpoint')
  start=Number(fields[1])
  selection=fields[2]!
 }
 const files:File[]=[]
 let total=0
 for(const [index,file] of inventory.files.entries()){
  if(selection[index]==='F')continue
  const code=selection[index]==='U'?'unbound_qwen_code_workspace':
   selection[index]==='R'?'qwen_code_transcript_unreadable':
   file.size>maxWire?'oversized_qwen_code_transcript':undefined
  if(code){
   files.push({...file,failure:{code,record:''}})
  }else{
   total+=file.size
   if(total>maxTotal)throw new Error('Qwen Code inventory limit')
   files.push(file)
  }
 }
 if(!Number.isSafeInteger(start)||start<0||start>files.length)throw new Error('invalid Qwen Code checkpoint')
 return {...inventory,files,start,position:(offset:number)=>`${offset}:${selection}`}
}

type Row=Record<string,unknown>
function asObject(value:unknown):Row|undefined{
 return value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Row:undefined
}
function object(value:unknown):Row{
 const row=asObject(value)
 if(!row)throw new Error('invalid Qwen Code object')
 return row
}

function hasMediaReferences(row:Row){
 const toolResult=asObject(row.toolCallResult)
 if(row.type==='tool_result'&&[toolResult?.artifacts,asObject(toolResult?.policyArtifacts)?.artifacts]
  .some(value=>Array.isArray(value)&&value.length>0))return true
 const payload=asObject(row.systemPayload)
 if(!payload)return false
 if((row.type==='user'||row.subtype==='notification')&&[payload.attachmentReferences,payload.resourceLinks].some(value=>Array.isArray(value)&&value.length>0))return true
 if(row.subtype==='session_artifact_snapshot')return Array.isArray(payload.artifacts)&&payload.artifacts.length>0
 return row.subtype==='session_artifact_event'&&Array.isArray(payload.changes)&&payload.changes.some(change=>asObject(asObject(change)?.artifact))
}

function managed(row:Row){
 return row.type==='system'&&('managedSession' in row||row.subtype==='managed_session_header_v1'||
  row.subtype==='session_execution_engine'&&asObject(row.systemPayload)?.engine==='managed')
}

function partText(part:Row){
 if(typeof part.text==='string')return part.text
 const structured=asObject(part.functionResponse)??asObject(part.functionCall)
 return structured?JSON.stringify(clean(structured)):''
}

async function latestTitle(lines:readonly string[],session:string,signal?:AbortSignal){
 // Native JSON.stringify emits the ASCII subtype literally.
 if(!lines.some(line=>line.includes('"custom_title"')))return session
 let title=session
 const seen=new Set<string>()
 for(const line of lines){
  signal?.throwIfAborted()
  if(!line.trim())continue
  try{
   const row=object(JSON.parse(line))
   if(managed(row))continue
   const {id}=recordFields(row,session)
   if(seen.has(id))continue
   await validateRecord(Buffer.from(line),signal)
   seen.add(id)
   if(row.type!=='system'||row.subtype!=='custom_title')continue
   const candidate=asObject(row.systemPayload)?.customTitle
   if(typeof candidate==='string'&&candidate.length<=4096&&!candidate.includes('\0')&&Buffer.from(candidate).toString()===candidate)title=candidate
  }catch{ /* The record reader reports malformed JSON. */ }
 }
 signal?.throwIfAborted()
 return title
}

function recordFields(row:Row,session:string){
 if(row.sessionId!==session||typeof row.uuid!=='string'||!recordId.test(row.uuid)||typeof row.type!=='string'||
    !['user','assistant','tool_result','system'].includes(row.type))throw new Error('invalid Qwen Code identity')
 const parts=row.message===undefined?[]:object(row.message).parts??[]
 if(!Array.isArray(parts))throw new Error('invalid Qwen Code parts')
 const blocks=parts.map(object)
 const time=typeof row.timestamp==='string'&&row.timestamp.length<=256&&Number.isFinite(Date.parse(row.timestamp))?row.timestamp:null
 return {id:row.uuid,role:row.type,time,blocks}
}
function parseRow(row:Row,session:string){
 const fields=recordFields(row,session)
 return {...fields,
  body:fields.blocks.map(partText).filter(Boolean).join('\n'),
  missing:hasMediaReferences(row)}
}
async function* bytes(data:Buffer){
 for(let at=0;at<data.length;at+=65536)yield data.subarray(at,at+65536)
}
async function validateRecord(data:Buffer,signal:AbortSignal|undefined,header=false){
 let depth=0
 const identifiers=new Set<string>()
 for await(const token of parseJsonStream(bytes(data),{signal})){
  if(!header)continue
  if(token.kind==='object-start'||token.kind==='array-start')depth++
  if(token.kind==='object-end'||token.kind==='array-end')depth--
  if(depth===1&&token.kind==='key'&&(token.value==='cwd'||token.value==='sessionId')){
   if(identifiers.has(token.value))throw new Error('ambiguous Qwen Code binding')
   identifiers.add(token.value)
  }
 }
}
async function* textBlocks(text:string){
 for(let at=0;at<text.length;at+=16384)yield text.slice(at,at+16384)
}
function inline(value:unknown){
 if(!value||typeof value!=='object'||Array.isArray(value))return
 const {mimeType,data}=value as Row
 if(typeof mimeType!=='string'||mimeType.length>128||!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(mimeType)||
    typeof data!=='string'||data.length>Math.ceil(maxBlob/3)*4)return
 const decoded=Buffer.from(data,'base64')
 if(decoded.length<=maxBlob&&decoded.toString('base64')===data)return decoded
}

export async function* qwenCodeRecords(inventory:Awaited<ReturnType<typeof qwenCodePage>>,start:number,end:number,
 scope:ChunkScope,chunks:ArchiveChunkStore,store:CatalogAttachmentStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 for(let index=start;index<end;index++){
  signal?.throwIfAborted()
  const transcript=inventory.files[index]!,session=transcript.relative.slice(6,-6),conversation=digest(transcript.relative)
  const checkpoint:RecordInput={type:'checkpoint',position:inventory.position(index+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:index+1===inventory.files.length}
  if(transcript.failure){
   yield {type:'failure',...transcript.failure}
   yield checkpoint
   continue
  }
  const data=await sourceRead(()=>read(inventory.root,transcript,maxWire,signal))
  let lines:string[],header:Row
  try{
   lines=new TextDecoder('utf-8',{fatal:true}).decode(data).split(/\r?\n/,maxLines+2)
   if(lines.length>maxLines+1||!lines[0])throw new Error('invalid transcript')
   await validateRecord(Buffer.from(lines[0]!),signal,true)
   header=object(JSON.parse(lines[0]!))
  }catch{
   signal?.throwIfAborted()
   yield {type:'failure',code:'invalid_qwen_code_transcript',record:''}
   yield checkpoint
   continue
  }
  if(header.sessionId!==session||workspacePath(header.cwd)!==inventory.workspace){
   yield {type:'failure',code:'unbound_qwen_code_workspace',record:''}
   yield checkpoint
   continue
  }
  if(managed(header)){
   yield {type:'missing',capability:'history',code:'qwen_code_managed_history_unavailable'}
   yield checkpoint
   continue
  }
  const title=await latestTitle(lines,session,signal)
  const version=typeof header.version==='string'&&header.version.length<=256?header.version:undefined
  const metadata=Buffer.from(JSON.stringify({sessionId:session,source:transcript.relative,title,version}))
  const conversationRaw=await chunks.putRaw(scope,parseJsonStream(bytes(metadata),{signal}),{signal})
  yield {type:'conversation',id:conversation,title,raw:conversationRaw.id}
  let missing=false,managedSeen=false
  const recordDigests=new Map<string,string>()
  for(const [lineIndex,line] of lines.entries()){
   signal?.throwIfAborted()
   if(!line.trim())continue
   const rawBytes=Buffer.from(line)
   let row:ReturnType<typeof parseRow>
   try{
    const parsed=object(JSON.parse(line))
    if(managed(parsed)){managedSeen=true;continue}
    if(lineIndex!==0)await validateRecord(rawBytes,signal)
    row=parseRow(parsed,session)
   }catch{
    signal?.throwIfAborted()
    yield {type:'failure',code:'invalid_qwen_code_record',record:transcript.relative+':'+(lineIndex+1)}
    continue
   }
   const recordDigest=digest(rawBytes),previous=recordDigests.get(row.id)
   if(previous!==undefined){
    if(previous!==recordDigest)yield {type:'failure',code:'conflicting_qwen_code_record',record:transcript.relative+':'+(lineIndex+1)}
    continue
   }
   recordDigests.set(row.id,recordDigest)
   missing||=row.missing
   const attachments:ExistingAttachment[]=[],seen=new Set<string>()
   for(const part of row.blocks){
    if('fileData' in part)missing=true
    if(!('inlineData' in part))continue
    const data=inline(part.inlineData)
    if(!data){missing=true;continue}
    const sha256=digest(data)
    if(seen.has(sha256))continue
    if(attachments.length>=128){missing=true;continue}
    seen.add(sha256)
    const descriptor={id:row.id+'-'+sha256,fileName:'inline-'+attachments.length+'.bin',sha256,size:data.length}
    await store.put(scope,descriptor,bytes(data),signal)
    attachments.push(descriptor)
   }
   const raw=await chunks.putRaw(scope,parseJsonStream(bytes(rawBytes),{signal}),{signal})
   const content=await chunks.putText(scope,textBlocks(row.body),{signal})
   yield {type:'message',conversation,id:row.id,role:row.role,timestamp:row.time,content:content.id,raw:raw.id,attachments}
  }
  if(managedSeen)yield {type:'missing',capability:'history',code:'qwen_code_managed_history_unavailable'}
  if(missing)yield {type:'missing',capability:'attachments',code:'qwen_code_media_unavailable'}
  yield {type:'conversation-end',id:conversation,semantics:'snapshot-retain'}
  yield checkpoint
 }
 if(!inventory.files.length)yield {type:'checkpoint',position:inventory.position(0),sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
