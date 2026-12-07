import {createHash} from 'node:crypto'
import {constants,type Stats} from 'node:fs'
import {lstat,open,opendir} from 'node:fs/promises'
import {join,parse,resolve,sep} from 'node:path'
import {parseJsonStream} from './json-stream.ts'
import {type ArchiveChunkStore,type ChunkScope} from './chunk-store.ts'
import {CatalogAttachmentStore} from './catalog-attachments.ts'
import type {ExistingAttachment,RecordInput} from './catalog-types.ts'

const digest=(data:Uint8Array|string)=>createHash('sha256').update(data).digest('hex')
const maxWire=32*1024*1024,maxBlob=8*1024*1024,maxTotal=128*1024*1024,maxEntries=8192,maxLines=20000
const name=/^[A-Za-z0-9_.-]{1,256}$/
const identity=(stat:Stats)=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':')
type File={relative:string;size:number;identity:string;sha256:string}
export const qwenCodeAdapterVersion='qwen-code-local-ca374af-1'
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
async function read(root:string,relative:string,limit:number,expected?:File,signal?:AbortSignal):Promise<Buffer>{
 const parts=relative.split('/');if(parts.some(part=>part==='.'||part==='..'||!name.test(part)))throw new Error('invalid Qwen Code path')
 await rootPath(root)
 let parent=root;const ancestors=[{path:root,id:await directory(root)}]
 for(const part of parts.slice(0,-1)){parent=join(parent,part);ancestors.push({path:parent,id:await directory(parent)})}
 const path=join(parent,parts.at(-1)!),before=await lstat(path)
 if(!before.isFile()||before.nlink!==1||typeof process.getuid==='function'&&before.uid!==process.getuid()||before.isSymbolicLink()||before.size>limit||expected&&identity(before)!==expected.identity)throw new Error('Qwen Code source changed or unsafe')
 const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{const opened=await fd.stat();if(identity(opened)!==identity(before))throw new Error('Qwen Code source changed')
  const data=Buffer.alloc(opened.size)
  for(let at=0;at<data.length;){signal?.throwIfAborted();const {bytesRead:count}=await fd.read(data,at,Math.min(256*1024,data.length-at),at);if(!count)throw new Error('Qwen Code source changed');at+=count}
  if(identity(await fd.stat())!==identity(opened)||identity(await lstat(path))!==identity(opened))throw new Error('Qwen Code source changed')
  for(const entry of ancestors)if(await directory(entry.path)!==entry.id)throw new Error('Qwen Code source changed')
  if(expected&&(data.length!==expected.size||digest(data)!==expected.sha256))throw new Error('Qwen Code source changed')
  return data
 }finally{await fd.close()}
}
async function file(root:string,relative:string,limit:number,signal?:AbortSignal):Promise<File>{const path=join(root,...relative.split('/')),before=await lstat(path),data=await read(root,relative,limit,undefined,signal),after=await lstat(path)
 if(identity(before)!==identity(after))throw new Error('Qwen Code source changed')
 return {relative,size:data.length,identity:identity(after),sha256:digest(data)}
}
export function qwenCodeInventory(configured:string,signal?:AbortSignal){
 return sourceRead(()=>scanInventory(configured,signal))
}
async function scanInventory(configured:string,signal?:AbortSignal){
 const root=await rootPath(configured),files:(File & {failure?:string})[]=[]
 let total=0
 await directory(join(root,'chats'))
 const handle=await opendir(join(root,'chats'))
 let visited=0
 try{
  for(let entry=await handle.read();entry;entry=await handle.read()){
   signal?.throwIfAborted()
   if(++visited>maxEntries)throw new Error('Qwen Code directory entry limit')
   if(!name.test(entry.name)||!entry.name.endsWith('.jsonl'))continue
   const relative='chats/'+entry.name,stat=await lstat(join(root,relative))
   if(stat.isSymbolicLink())throw new Error('unsafe Qwen Code transcript')
   if(!stat.isFile()||stat.size>maxWire){
    files.push({relative,size:stat.size,identity:identity(stat),sha256:'',failure:stat.isFile()?'oversized_qwen_code_transcript':'invalid_qwen_code_transcript'})
    continue
   }
   if(total+stat.size>maxTotal)throw new Error('Qwen Code inventory limit')
   const transcript=await file(root,relative,maxWire,signal)
   total+=transcript.size
   if(total>maxTotal)throw new Error('Qwen Code inventory limit')
   files.push(transcript)
  }
 }finally{await handle.close()}
 files.sort((a,b)=>a.relative.localeCompare(b.relative,'en'))
 return {root,files,fingerprint:digest(JSON.stringify([root,files]))}
}

type Row=Record<string,unknown>
function object(value:unknown):Row{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('invalid Qwen Code object')
 return value as Row
}
function hasMediaReferences(row:Row){
 const pending:unknown[]=[row]
 while(pending.length){
  const value=pending.pop()
  if(!value||typeof value!=='object')continue
  for(const [key,child] of Object.entries(value)){
   if((key==='attachmentReferences'||key==='resourceLinks')&&Array.isArray(child)&&child.length)return true
   if(child&&typeof child==='object')pending.push(child)
  }
 }
 return false
}
function parseRow(line:string,session:string){
 const row=object(JSON.parse(line))
 if(row.sessionId!==session||typeof row.uuid!=='string'||!row.uuid||typeof row.type!=='string'||
    !['user','assistant','tool_result','system'].includes(row.type))throw new Error('invalid Qwen Code identity')
 const parts=row.message===undefined?[]:object(row.message).parts??[]
 if(!Array.isArray(parts))throw new Error('invalid Qwen Code parts')
 const blocks=parts.map(object)
 const time=typeof row.timestamp==='string'?Date.parse(row.timestamp):NaN
 return {role:row.type,time:Number.isFinite(time)?new Date(time).toISOString():null,blocks,
  body:blocks.flatMap(part=>typeof part.text==='string'?[part.text]:[]).join('\n'),
  missing:hasMediaReferences(row)}
}
async function* bytes(data:Buffer){
 for(let at=0;at<data.length;at+=65536)yield data.subarray(at,at+65536)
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

export async function* qwenCodeRecords(inventory:Awaited<ReturnType<typeof qwenCodeInventory>>,start:number,end:number,
 scope:ChunkScope,chunks:ArchiveChunkStore,store:CatalogAttachmentStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 for(let index=start;index<end;index++){
  signal?.throwIfAborted()
  const transcript=inventory.files[index]!,session=transcript.relative.slice(6,-6),conversation=digest(transcript.relative)
  const checkpoint:RecordInput={type:'checkpoint',position:String(index+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:index+1===inventory.files.length}
  if(transcript.failure){
   yield {type:'failure',code:transcript.failure,record:transcript.relative}
   yield checkpoint
   continue
  }
  const data=await sourceRead(()=>read(inventory.root,transcript.relative,maxWire,transcript,signal))
  let lines:string[]
  try{
   lines=new TextDecoder('utf-8',{fatal:true}).decode(data).split(/\r?\n/,maxLines+2)
   if(lines.length>maxLines+1||!lines.some(line=>line.trim()))throw new Error('invalid transcript')
  }catch{
   yield {type:'failure',code:'invalid_qwen_code_transcript',record:transcript.relative}
   yield checkpoint
   continue
  }
  const metadata=Buffer.from(JSON.stringify({sessionId:session,source:transcript.relative}))
  const conversationRaw=await chunks.putRaw(scope,parseJsonStream(bytes(metadata),{signal}),{signal})
  yield {type:'conversation',id:conversation,title:session,raw:conversationRaw.id}
  let missing=false
  for(const [lineIndex,line] of lines.entries()){
   signal?.throwIfAborted()
   if(!line.trim())continue
   const rawBytes=Buffer.from(line)
   let row:ReturnType<typeof parseRow>
   try{
    row=parseRow(line,session)
    for await(const _event of parseJsonStream(bytes(rawBytes),{signal})){ /* Validate before writing. */ }
   }catch{
    signal?.throwIfAborted()
    yield {type:'failure',code:'invalid_qwen_code_record',record:transcript.relative+':'+(lineIndex+1)}
    continue
   }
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
    const descriptor={id:'line-'+(lineIndex+1)+'-'+sha256,fileName:'inline-'+attachments.length+'.bin',sha256,size:data.length}
    await store.put(scope,descriptor,bytes(data),signal)
    attachments.push(descriptor)
   }
   const raw=await chunks.putRaw(scope,parseJsonStream(bytes(rawBytes),{signal}),{signal})
   const content=await chunks.putText(scope,textBlocks(row.body),{signal})
   yield {type:'message',conversation,id:'line:'+(lineIndex+1),role:row.role,timestamp:row.time,content:content.id,raw:raw.id,attachments}
  }
  if(missing)yield {type:'missing',capability:'attachments',code:'qwen_code_media_unavailable'}
  yield {type:'conversation-end',id:conversation,semantics:'snapshot-retain'}
  yield checkpoint
 }
 if(!inventory.files.length)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
