import {createHash} from 'node:crypto'
import {constants,closeSync,fstatSync,lstatSync,openSync,opendirSync,readSync,type Stats} from 'node:fs'
import {join,parse,resolve,sep} from 'node:path'
import {parseJsonStream} from './json-stream.ts'
import {clean} from './store.ts'
import {ChunkStoreError,type ArchiveChunkStore,type ChunkScope} from './chunk-store.ts'
import {CatalogAttachmentStore} from './catalog-attachments.ts'
import type {ExistingAttachment,RecordInput} from './catalog-types.ts'

const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex')
const maxFile=32*1024*1024,maxTotal=8*1024*1024*1024,maxFiles=4096,maxEntries=8192,maxLines=20000
const maxMedia=8*1024*1024,maxMediaCount=128
export const codexAdapterVersion='codex-rollout-jsonl-2'
type Entry={relative:string;size:number;identity:string}
export type CodexInventory={root:string;files:readonly Entry[];fingerprint:string}
type Row=Record<string,unknown>
const object=(value:unknown):Row=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('invalid Codex record');return value as Row}
const validUtf8=(value:string)=>Buffer.from(value).toString()===value
const identity=(stat:Stats)=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':')
function directory(path:string){const stat=lstatSync(path)
 if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o022)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw new Error('unsafe Codex directory')
 return identity(stat)
}
function rootPath(configured:string){const root=resolve(configured);let current=parse(root).root
 for(const part of root.slice(current.length).split(sep).filter(Boolean)){const parent=lstatSync(current)
  if((parent.mode&0o022)!==0&&!(parent.uid===0&&(parent.mode&0o1000)!==0))throw new Error('unsafe Codex ancestor')
  current=join(current,part);const child=lstatSync(current)
  if(!child.isDirectory()||child.isSymbolicLink())throw new Error('unsafe Codex ancestor')
 }
 directory(root);return root
}
function validPath(relative:string){const parts=relative.split('/')
 return parts.length===4&&/^20\d\d$/.test(parts[0]!)&&/^(0[1-9]|1[0-2])$/.test(parts[1]!)&&/^(0[1-9]|[12]\d|3[01])$/.test(parts[2]!)&&/^rollout-[A-Za-z0-9T_:.+-]{1,160}\.jsonl$/.test(parts[3]!)
}
function read(root:string,file:Entry){if(!validPath(file.relative)||file.size>maxFile)throw new Error('Codex source file limit')
 const parts=file.relative.split('/');let parent=root;const ancestors=[{path:root,id:directory(root)}]
 for(const part of parts.slice(0,-1)){parent=join(parent,part);ancestors.push({path:parent,id:directory(parent)})}
 const path=join(parent,parts.at(-1)!),before=lstatSync(path)
 if(!before.isFile()||before.isSymbolicLink()||before.size>maxFile||identity(before)!==file.identity)throw new Error('Codex source changed or unsafe')
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{const opened=fstatSync(fd);if(identity(opened)!==identity(before))throw new Error('Codex source changed')
  const data=Buffer.alloc(opened.size)
  for(let at=0;at<data.length;){const n=readSync(fd,data,at,data.length-at,at);if(!n)throw new Error('Codex source changed');at+=n}
  if(identity(fstatSync(fd))!==identity(opened)||identity(lstatSync(path))!==identity(opened)||ancestors.some(item=>directory(item.path)!==item.id))throw new Error('Codex source changed')
  return data
 }finally{closeSync(fd)}
}
export function codexInventory(configured:string,signal?:AbortSignal):CodexInventory{
 const root=rootPath(configured),files:Entry[]=[];let total=0,budget=maxEntries
 const scan=(path:string,parts:string[])=>{directory(path);const dir=opendirSync(path)
  try{for(;;){signal?.throwIfAborted();const item=dir.readSync();if(!item)break;if(--budget<0)throw new Error('Codex source entry limit')
   if(item.isSymbolicLink())throw new Error('unsafe Codex source link')
   const next=[...parts,item.name],relative=next.join('/')
   if(item.isDirectory()){
    if(next.length===1&&/^20\d\d$/.test(item.name)||next.length===2&&/^(0[1-9]|1[0-2])$/.test(item.name)||next.length===3&&/^(0[1-9]|[12]\d|3[01])$/.test(item.name))scan(join(path,item.name),next)
   }else if(item.isFile()&&validPath(relative)){
    const stat=lstatSync(join(path,item.name));if(!stat.isFile()||stat.isSymbolicLink()||files.length>=maxFiles||total+stat.size>maxTotal)throw new Error('Codex source inventory limit')
    files.push({relative,size:stat.size,identity:identity(stat)});total+=stat.size
   }
  }}finally{dir.closeSync()}
 }
 scan(root,[]);files.sort((a,b)=>a.relative.localeCompare(b.relative))
 return {root,files,fingerprint:hash(JSON.stringify([root,files]))}
}
function depth(value:unknown){const stack=[{value,level:0}];let nodes=0
 while(stack.length){const item=stack.pop()!;if(++nodes>200000||item.level>64)throw new Error('invalid Codex JSON depth');if(item.value&&typeof item.value==='object')for(const child of Object.values(item.value))stack.push({value:child,level:item.level+1})}
}
function scrub(value:unknown):unknown{
 if(Array.isArray(value))return value.map(scrub)
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>{
  if(key==='image_url'&&(value as Row).type==='input_image'||key==='audio_url'&&(value as Row).type==='input_audio')return [key,'[MEDIA REFERENCE]']
  if(['input','arguments','args','output','result'].includes(key)&&typeof item==='string'){
   try{const parsed=JSON.parse(item) as unknown;depth(parsed);return [key,parsed&&typeof parsed==='object'?clean(scrub(parsed)):'[REDACTED OPAQUE TOOL VALUE]']}
   catch{return [key,'[REDACTED OPAQUE TOOL VALUE]']}
  }
  return [key,scrub(item)]
 }))
 return value
}
function content(value:unknown):string{if(typeof value==='string')return value;if(!Array.isArray(value))return ''
 return value.map(item=>{const part=object(item);return ['input_text','output_text','text'].includes(String(part.type))&&typeof part.text==='string'?part.text:''}).filter(Boolean).join('\n')
}
type Media={id:string;fileName:string;data:Buffer}
const imageTypes:Readonly<Record<string,string>>={'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif'}
const audioTypes:Readonly<Record<string,string>>={'audio/wav':'wav','audio/x-wav':'wav','audio/mpeg':'mp3','audio/ogg':'ogg','audio/webm':'webm'}
function media(value:unknown,line:number){const found:Media[]=[];let missing=false
 if(typeof value==='string'){
  try{const decoded=JSON.parse(value) as unknown;depth(decoded)
   if(Array.isArray(decoded))return media(decoded,line)
  }catch{/* Opaque tool output may contain a media reference. */}
  return {found,missing:/image_url|audio_url|file_id|data:/i.test(value)}
 }
 if(!Array.isArray(value))return {found,missing}
 for(const entry of value){const part=object(entry)
  if(part.type!=='input_image'&&part.type!=='input_audio')continue
  const url=part.type==='input_image'?part.image_url:part.audio_url
  if(typeof url!=='string'){missing=true;continue}
  const match=/^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]*)$/i.exec(url)
  if(!match){if(url.startsWith('data:'))throw new Error('invalid Codex media');missing=true;continue}
  const allowed=part.type==='input_image'?imageTypes:audioTypes,extension=allowed[match[1]!.toLowerCase()]
  if(!extension){missing=true;continue}
  const encoded=match[2]!
  if(encoded.length>Math.ceil(maxMedia*4/3)+4||!/^([A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))throw new Error('invalid Codex media')
  const data=Buffer.from(encoded,'base64')
  if(!data.length||data.length>maxMedia||data.toString('base64')!==encoded||found.length>=maxMediaCount)throw new Error('invalid Codex media')
  found.push({id:`line:${line}:media:${found.length}`,fileName:`media-${found.length}.${extension}`,data})
 }
 return {found,missing}
}
type Parsed={line:number;role:string;text:string;timestamp:string|null;raw:unknown;media:Media[];missing:boolean}
function parsed(data:Buffer){const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data),lines=text.split('\n')
 if(lines.length-1>maxLines||lines.at(-1)!=='')throw new Error('invalid Codex JSONL framing')
 const rows:Parsed[]=[];let sessionId:string|undefined,mediaCount=0
 for(let i=0;i<lines.length-1;i++){const row=object(JSON.parse(lines[i]!) as unknown);depth(row)
  if(row.type==='session_meta'){const payload=object(row.payload);if(typeof payload.id!=='string'||!payload.id||payload.id.length>256||payload.id.includes('\0')||!validUtf8(payload.id)||sessionId&&sessionId!==payload.id)throw new Error('mixed Codex session IDs');sessionId=payload.id}
  const payload=row.payload&&typeof row.payload==='object'&&!Array.isArray(row.payload)?row.payload as Row:{}
  const role=row.type==='response_item'&&payload.type==='message'&&typeof payload.role==='string'?payload.role:row.type==='event_msg'&&payload.type==='user_message'?'user':String(row.type??'event')
  const body=row.type==='response_item'&&payload.type==='message'?content(payload.content):row.type==='event_msg'&&payload.type==='user_message'&&typeof payload.message==='string'?payload.message:''
  const mediaInput=row.type==='response_item'&&payload.type==='message'?payload.content:
   row.type==='response_item'&&['function_call_output','custom_tool_call_output'].includes(String(payload.type))?payload.output:undefined
  const embedded=media(mediaInput,i+1)
  mediaCount+=embedded.found.length;if(mediaCount>maxMediaCount)throw new Error('Codex media count limit')
  if(!role||role.length>256||role.includes('\0')||!validUtf8(role)||!validUtf8(body)||Buffer.byteLength(body)>1024*1024)throw new Error('invalid Codex projection')
  const ms=typeof row.timestamp==='string'?Date.parse(row.timestamp):NaN
  rows.push({line:i+1,role,text:body,timestamp:Number.isFinite(ms)?new Date(ms).toISOString():null,raw:clean(scrub(row)),media:embedded.found,missing:embedded.missing})
 }
 if(!rows.length||!sessionId)throw new Error('Codex session metadata unavailable')
 return {rows,sessionId}
}
async function* bytes(value:Uint8Array){for(let i=0;i<value.length;i+=65536)yield value.subarray(i,i+65536)}
async function* textBytes(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(bytes(Buffer.from(JSON.stringify(value))),{signal}),{signal})).id}
export async function* codexRecords(inventory:CodexInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,attachments:CatalogAttachmentStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 for(let i=start;i<end;i++){signal?.throwIfAborted();const file=inventory.files[i]!
  if(file.size>maxFile){yield {type:'failure',code:'codex_file_too_large',record:file.relative};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  const data=read(inventory.root,file);let result:ReturnType<typeof parsed>
  try{result=parsed(data)}catch(error){if(signal?.aborted)throw error
   yield {type:'failure',code:'invalid_codex_rollout',record:file.relative};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  const conversation=hash(file.relative),title=result.rows.find(row=>row.role==='user'&&row.text.trim())?.text.trim().slice(0,256)??result.sessionId
  let conversationRaw:string,sealed:{content:string;raw:string;attachments:ExistingAttachment[]}[]
  try{conversationRaw=await raw(chunks,scope,clean({format:'codex-rollout-jsonl',source:file.relative,nativeSessionId:result.sessionId,originalBytesRetained:false}),signal);sealed=[]
   for(const row of result.rows){signal?.throwIfAborted();sealed.push({content:(await chunks.putText(scope,textBytes(row.text),{signal})).id,raw:await raw(chunks,scope,row.raw,signal),attachments:[]})}
   for(const [index,row] of result.rows.entries())for(const item of row.media){signal?.throwIfAborted()
    const descriptor={id:item.id,fileName:item.fileName,sha256:hash(item.data),size:item.data.length}
    await attachments.put(scope,descriptor,bytes(item.data),signal);sealed[index]!.attachments.push(descriptor)}
  }catch(error){if(!(error instanceof ChunkStoreError)||!['invalid_json','invalid_input','budget_exceeded'].includes(error.code))throw error
   yield {type:'failure',code:'invalid_codex_raw',record:file.relative};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  yield {type:'conversation',id:conversation,title,raw:conversationRaw}
  for(const [index,row] of result.rows.entries())yield {type:'message',conversation,id:`line:${row.line}`,role:row.role,timestamp:row.timestamp,content:sealed[index]!.content,raw:sealed[index]!.raw,attachments:sealed[index]!.attachments}
  if(result.rows.some(row=>row.missing))yield {type:'missing',capability:'attachments',code:'codex_external_media_not_copied'}
  yield {type:'conversation-end',id:conversation,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length}
 }
 if(!inventory.files.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
