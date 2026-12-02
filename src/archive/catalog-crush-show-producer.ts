import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {lstatSync,realpathSync} from 'node:fs'
import {join,parse,resolve,sep} from 'node:path'
import {parseJsonStream} from './json-stream.ts'
import {ChunkStoreError,type ArchiveChunkStore,type ChunkScope} from './chunk-store.ts'
import type {RecordInput} from './catalog-types.ts'
import {clean} from './store.ts'

const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex')
const maxFile=8*1024*1024,maxTotal=64*1024*1024,maxFiles=256,maxMessages=10000
type File={name:string;size:number;sha256:string;identity:string;uuid:string|null}
export type CrushShowInventory={root:string;files:readonly File[];fingerprint:string}
export const crushShowAdapterVersion='crush-9bf5585-session-show-json-1'
const scanChild=String.raw`
const fs=require('node:fs'),crypto=require('node:crypto')
if(process.cwd()!==process.argv[1])process.exit(76)
const identity=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
const files=[];let total=0,visited=0
try{
 for(const item of fs.readdirSync('.',{withFileTypes:true})){
  if(++visited>4096||item.isSymbolicLink())throw Error('entry')
  if(!item.name.endsWith('.json'))continue
  if(files.length>=256)throw Error('count')
  let fd;try{fd=fs.openSync(item.name,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
   const before=fs.fstatSync(fd);if(!before.isFile()||before.size>8388608)throw Error('file')
   total+=before.size;if(total>67108864)throw Error('total')
   const h=crypto.createHash('sha256'),buffer=Buffer.alloc(65536),parts=[];let at=0
   while(at<before.size){const n=fs.readSync(fd,buffer,0,Math.min(buffer.length,before.size-at),at);if(!n)throw Error('short');const part=Buffer.from(buffer.subarray(0,n));h.update(part);parts.push(part);at+=n}
   if(fs.readSync(fd,buffer,0,1,at))throw Error('growth')
   if(identity(before)!==identity(fs.fstatSync(fd))||identity(before)!==identity(fs.lstatSync(item.name)))throw Error('changed')
   let uuid=null;try{const row=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(parts)))
    if(row&&row.meta&&typeof row.meta.uuid==='string'&&row.meta.uuid.length>0&&row.meta.uuid.length<=256&&!row.meta.uuid.includes('\0')&&Buffer.from(row.meta.uuid).toString('utf8')===row.meta.uuid)uuid=row.meta.uuid
   }catch{}
   files.push({name:item.name,size:before.size,sha256:h.digest('hex'),identity:identity(before),uuid})
  }finally{if(fd!==undefined)fs.closeSync(fd)}
 }
 files.sort((a,b)=>a.name.localeCompare(b.name));process.stdout.write(JSON.stringify(files))
}catch{process.exit(77)}
`
const readChild=String.raw`
const fs=require('node:fs');if(process.cwd()!==process.argv[1])process.exit(76)
const name=process.argv[2];let fd
try{fd=fs.openSync(name,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
 const before=fs.fstatSync(fd);if(!before.isFile()||before.size>8388608)process.exit(77)
 const data=Buffer.alloc(before.size);let at=0
 while(at<data.length){const n=fs.readSync(fd,data,at,data.length-at,at);if(!n)process.exit(78);at+=n}
 if(fs.readSync(fd,Buffer.alloc(1),0,1,at))process.exit(78)
 const identity=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
 if(identity(before)!==identity(fs.fstatSync(fd))||identity(before)!==identity(fs.lstatSync(name)))process.exit(78)
 process.stdout.write(JSON.stringify({identity:identity(before),size:data.length})+'\n');process.stdout.write(data)
}catch{process.exit(77)}finally{if(fd!==undefined)fs.closeSync(fd)}
`
function rootPath(root:string){const path=resolve(root);let current=parse(path).root
 for(const part of path.slice(current.length).split(sep).filter(Boolean)){current=join(current,part);const stat=lstatSync(current);if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('unsafe Crush root')}
 const canonical=realpathSync(path);if(canonical!==path)throw new Error('unsafe Crush root');return canonical}
function safeName(value:string){return value.length>0&&value!=='.'&&value!=='..'&&!value.includes('/')&&!value.includes('\\')&&!value.includes('\0')&&Buffer.from(value).toString('utf8')===value}
export function crushShowInventory(configuredRoot:string):CrushShowInventory{
 const root=rootPath(configuredRoot),result=spawnSync(process.execPath,['-e',scanChild,root],{cwd:root,env:{},timeout:60000,maxBuffer:512*1024})
 if(result.error||result.status!==0)throw new Error('unsafe Crush inventory')
 const files=JSON.parse(result.stdout.toString()) as File[]
 if(!Array.isArray(files)||files.length>maxFiles||files.reduce((sum,file)=>sum+file.size,0)>maxTotal||files.some(file=>!safeName(file.name)||file.uuid!==null&&!valid(file.uuid,256)))throw new Error('invalid Crush inventory')
 return {root,files,fingerprint:hash(JSON.stringify([root,files.map(file=>[file.name,file.sha256])]))}
}
function bytes(root:string,file:File){if(!safeName(file.name))throw new Error('unsafe Crush filename')
 const result=spawnSync(process.execPath,['-e',readChild,root,file.name],{cwd:root,env:{},timeout:15000,maxBuffer:maxFile+4096})
 if(result.error||result.status!==0)throw new Error('Crush source changed')
 const lf=result.stdout.indexOf(10);if(lf<0||lf>4096)throw new Error('Crush reader frame')
 const frame=JSON.parse(result.stdout.subarray(0,lf).toString()) as {identity:string;size:number},data=result.stdout.subarray(lf+1)
 if(frame.identity!==file.identity||frame.size!==data.length||data.length!==file.size||hash(data)!==file.sha256)throw new Error('Crush source changed')
 return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)
}
const object=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('invalid Crush object');return v as Record<string,unknown>}
const valid=(v:unknown,max=4096):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&!v.includes('\0')&&Buffer.from(v).toString('utf8')===v
const timestamp=(v:unknown)=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(v)||Number.isNaN(Date.parse(v)))throw new Error('invalid Crush timestamp');return new Date(v).toISOString()}
function optionalStrings(part:Record<string,unknown>,fields:readonly string[]){for(const field of fields)if(part[field]!==undefined&&typeof part[field]!=='string')throw new Error('invalid Crush part field')}
function optionalNumbers(part:Record<string,unknown>,fields:readonly string[]){for(const field of fields)if(part[field]!==undefined&&(typeof part[field]!=='number'||!Number.isSafeInteger(part[field])||Number(part[field])<0))throw new Error('invalid Crush part number')}
async function* rawBytes(value:unknown){const data=Buffer.from(JSON.stringify(value));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id}
async function* textChunks(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
type Message={id:string;role:string;created:string;content:string;raw:unknown;media:boolean}
function parseShow(source:string,name:string){const show=object(JSON.parse(source)),meta=object(show.meta)
 if(!valid(meta.uuid,256)||!valid(meta.id,256)||!Array.isArray(show.messages)||show.messages.length>maxMessages)throw new Error('invalid Crush show export')
 const title=valid(meta.title)&&meta.title.trim()?meta.title.trim():meta.uuid
 const messages:Message[]=[],seen=new Set<string>()
 for(const item of show.messages){const row=object(item)
  if(!valid(row.id,256)||!valid(row.role,256)||seen.has(row.id)||!Array.isArray(row.parts)||row.parts.length>256)throw new Error('invalid Crush show message')
  seen.add(row.id);const chunks:string[]=[];let media=false
  for(const item of row.parts){const part=object(item)
   if(!valid(part.type,256))throw new Error('invalid Crush show part')
   switch(part.type){
    case 'text':optionalStrings(part,['text']);break
    case 'reasoning':optionalStrings(part,['thinking']);optionalNumbers(part,['started_at','finished_at']);break
    case 'tool_call':optionalStrings(part,['tool_call_id','name','input']);optionalNumbers(part,['started_at_ms']);break
    case 'tool_result':optionalStrings(part,['tool_call_id','name','content','mime_type']);optionalNumbers(part,['finished_at_ms']);if(part.is_error!==undefined&&typeof part.is_error!=='boolean')throw new Error('invalid Crush part field');break
    case 'binary':optionalStrings(part,['mime_type']);optionalNumbers(part,['size']);break
    case 'image_url':optionalStrings(part,['url','detail']);break
    case 'finish':optionalStrings(part,['reason']);optionalNumbers(part,['time']);break
   }
   if(part.type==='text'&&typeof part.text==='string')chunks.push(part.text)
   else if(part.type==='reasoning'&&typeof part.thinking==='string')chunks.push(part.thinking)
   else if(part.type==='tool_call'&&typeof part.name==='string')chunks.push(part.name)
   else if(part.type==='tool_result'&&typeof part.content==='string')chunks.push(part.content)
   else if(part.type==='shell_command'&&typeof part.output==='string')chunks.push(part.output)
   else if(part.type==='sub_agent_report'&&typeof part.output==='string')chunks.push(part.output)
   if(part.type==='binary'||part.type==='image_url'||part.type==='tool_result'&&part.mime_type)media=true
  }
  const content=chunks.join('\n');if(Buffer.byteLength(content)>1048576)throw new Error('Crush text limit')
  messages.push({id:row.id,role:row.role,created:timestamp(row.created),content,raw:clean(row),media})
 }
 return {id:`${meta.uuid}#file:${hash(name)}`,title,messages,raw:clean({format:'crush-session-show-json',sourceFile:name,meta,originalBytesRetained:false,lossyNativeProjection:true})}
}
export async function* crushShowRecords(root:string,inventory:CrushShowInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 if(rootPath(root)!==inventory.root)throw new Error('Crush source changed')
 if(start===0)yield {type:'missing',capability:'history',code:'crush_show_json_is_lossy'}
 for(let i=start;i<end;i++){
  signal?.throwIfAborted();const file=inventory.files[i]!
  const earlier=file.uuid===null?[]:inventory.files.slice(0,i).filter(other=>other.uuid===file.uuid)
  if(earlier.some(other=>other.sha256===file.sha256)){yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  if(earlier.length)yield {type:'failure',code:'conflicting_crush_show_snapshot',record:file.name}
  let show:ReturnType<typeof parseShow>
  try{show=parseShow(bytes(inventory.root,file),file.name)}catch(error){if(error instanceof Error&&/source changed|unsafe Crush|reader frame/.test(error.message))throw error
   yield {type:'failure',code:'invalid_crush_show_json',record:file.name};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  let convRaw:string,sealed:{content:string;raw:string}[]
  try{convRaw=await raw(chunks,scope,show.raw,signal);sealed=[]
   for(const message of show.messages){signal?.throwIfAborted();sealed.push({content:(await chunks.putText(scope,textChunks(message.content),{signal})).id,raw:await raw(chunks,scope,message.raw,signal)})}
  }catch(error){if(!(error instanceof ChunkStoreError)||!['invalid_json','invalid_input','budget_exceeded'].includes(error.code))throw error
   yield {type:'failure',code:'invalid_crush_show_raw',record:file.name};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  yield {type:'conversation',id:show.id,title:show.title,raw:convRaw}
  for(const [j,message] of show.messages.entries()){if(message.media)yield {type:'missing',capability:'attachments',code:'crush_show_media_bytes_absent'}
   yield {type:'message',conversation:show.id,id:message.id,role:message.role,timestamp:message.created,content:sealed[j]!.content,raw:sealed[j]!.raw}}
  yield {type:'conversation-end',id:show.id,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length}
 }
 if(!inventory.files.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
