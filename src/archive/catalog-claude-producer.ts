import {createHash} from 'node:crypto'
import {constants,closeSync,fstatSync,lstatSync,openSync,opendirSync,readSync,type Stats} from 'node:fs'
import {basename,join,parse,resolve,sep} from 'node:path'
import {parseJsonStream} from './json-stream.ts'
import {clean} from './store.ts'
import {ChunkStoreError,type ArchiveChunkStore,type ChunkScope} from './chunk-store.ts'
import {CatalogAttachmentStore} from './catalog-attachments.ts'
import type {ExistingAttachment,RecordInput} from './catalog-types.ts'

const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex')
const maxFile=32*1024*1024,maxTotal=64*1024*1024,maxFiles=256,maxEntries=8192,maxLines=10000,maxMedia=8*1024*1024,maxMediaCount=128
export const claudeAdapterVersion='claude-code-jsonl-sdk-6caae8d-1'
type Sidecar={relative:string;size:number;identity:string;digest:string}
type Entry={relative:string;size:number;identity:string;digest:string;sidecar?:Sidecar;unsupported?:true}
export type ClaudeInventory={root:string;files:readonly Entry[];fingerprint:string}
const uuid=/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const identity=(stat:Stats)=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':')
function directory(path:string){const stat=lstatSync(path)
 if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o022)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw new Error('unsafe Claude directory')
 return identity(stat)
}
function rootPath(configured:string){const root=resolve(configured);let current=parse(root).root
 for(const part of root.slice(current.length).split(sep).filter(Boolean)){const stat=lstatSync(current)
  if((stat.mode&0o022)!==0&&!(stat.uid===0&&(stat.mode&0o1000)!==0))throw new Error('unsafe Claude ancestor')
  current=join(current,part);const child=lstatSync(current)
  if(!child.isDirectory()||child.isSymbolicLink())throw new Error('unsafe Claude ancestor')
 }
 directory(root);return root
}
function validPath(relativePath:string){const parts=relativePath.split('/'),project=parts[0],leaf=parts.at(-1)!
 if(!project||!/^[A-Za-z0-9_.-]{1,256}$/.test(project))return false
 if(parts.length===2)return uuid.test(leaf.slice(0,-6))&&leaf.endsWith('.jsonl')
 if(parts.length<4||parts.length>17||!uuid.test(parts[1]!)||parts[2]!=='subagents'||!/^agent-[A-Za-z0-9_-]{1,256}\.jsonl$/.test(leaf))return false
 return parts.slice(3,-1).every(part=>/^[A-Za-z0-9_.-]{1,256}$/.test(part))
}
function read(root:string,relativePath:string,expected?:string,sidecar=false){if(!(sidecar?relativePath.endsWith('.meta.json')&&validPath(relativePath.replace(/\.meta\.json$/,'.jsonl')):validPath(relativePath)))throw new Error('invalid Claude path')
 const parts=relativePath.split('/');let parent=root
 const ancestors=[{path:root,id:directory(root)}]
 for(const part of parts.slice(0,-1)){parent=join(parent,part);ancestors.push({path:parent,id:directory(parent)})}
 const path=join(parent,parts.at(-1)!),before=lstatSync(path)
 if(!before.isFile()||before.isSymbolicLink()||before.size>(sidecar?1024*1024:maxFile)||expected!==undefined&&identity(before)!==expected)throw new Error('Claude source changed or unsafe')
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{const opened=fstatSync(fd);if(identity(opened)!==identity(before))throw new Error('Claude source changed')
  const data=Buffer.alloc(opened.size)
  for(let at=0;at<data.length;){const n=readSync(fd,data,at,data.length-at,at);if(!n)throw new Error('Claude source changed');at+=n}
  if(identity(fstatSync(fd))!==identity(opened)||identity(lstatSync(path))!==identity(opened)||ancestors.some(item=>directory(item.path)!==item.id))throw new Error('Claude source changed')
  return data
 }finally{closeSync(fd)}
}
export function claudeInventory(configured:string,signal?:AbortSignal):ClaudeInventory{
 const root=rootPath(configured),files:Entry[]=[];let total=0,budget=maxEntries
 const scan=(path:string,parts:string[])=>{directory(path);const dir=opendirSync(path)
  try{for(;;){signal?.throwIfAborted();const item=dir.readSync();if(!item)break;if(--budget<0)throw new Error('Claude source entry limit')
   if(item.isSymbolicLink())throw new Error('unsafe Claude source link')
   const next=[...parts,item.name],relativePath=next.join('/')
   if(item.isDirectory()){
    if(next.length===1&&/^[A-Za-z0-9_.-]{1,256}$/.test(item.name))scan(join(path,item.name),next)
    else if(next.length===2&&uuid.test(item.name))scan(join(path,item.name),next)
    else if(next.length===3&&item.name==='subagents')scan(join(path,item.name),next)
    else if(parts[2]==='subagents'){
     if(next.length>=17)throw new Error('Claude subagent depth limit')
     if(/^[A-Za-z0-9_.-]{1,256}$/.test(item.name))scan(join(path,item.name),next)
    }
   }else if(item.isFile()&&validPath(relativePath)){
    const stat=lstatSync(join(path,item.name)),id=identity(stat)
    if(files.length>=maxFiles||stat.size>maxFile||total+stat.size>maxTotal)throw new Error('Claude source inventory limit')
    const data=read(root,relativePath,id);total+=data.length
    let sidecar:Sidecar|undefined
    if(relativePath.includes('/subagents/')){
     const sidePath=relativePath.replace(/\.jsonl$/,'.meta.json'),absolute=join(root,...sidePath.split('/'))
     let sideStat:Stats|undefined
     try{sideStat=lstatSync(absolute)}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
     if(sideStat){if(total+sideStat.size>maxTotal)throw new Error('Claude source inventory limit')
      const sideData=read(root,sidePath,identity(sideStat),true);total+=sideData.length
      sidecar={relative:sidePath,size:sideData.length,identity:identity(sideStat),digest:hash(sideData)}
     }
    }
    files.push({relative:relativePath,size:data.length,identity:id,digest:hash(data),...(sidecar?{sidecar}:{})})
   }else if(item.isFile()&&item.name.endsWith('.jsonl')){
    // A transcript-looking file outside the supported layout is reported, never silently skipped.
    const stat=lstatSync(join(path,item.name))
    if(files.length>=maxFiles)throw new Error('Claude source inventory limit')
    files.push({relative:relativePath,size:stat.size,identity:identity(stat),digest:'',unsupported:true})
   }
  }}finally{dir.closeSync()}
 }
 scan(root,[])
 files.sort((a,b)=>a.relative.localeCompare(b.relative))
 return {root,files,fingerprint:hash(JSON.stringify([root,files]))}
}
type Row=Record<string,unknown>
const object=(value:unknown):Row=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('invalid Claude row');return value as Row}
function depth(value:unknown){const stack=[{value,level:0}];let nodes=0
 while(stack.length){const item=stack.pop()!;if(++nodes>200000||item.level>64)throw new Error('invalid Claude JSON depth');if(item.value&&typeof item.value==='object')for(const child of Object.values(item.value))stack.push({value:child,level:item.level+1})}
}
type Media={id:string;fileName:string;data:Buffer}
function media(value:unknown,messageId:string){const found:Media[]=[];let missing=false;const stack=[value];let visited=0
 while(stack.length){const item=stack.pop();if(++visited>200000)throw new Error('Claude media traversal limit')
  if(Array.isArray(item)){for(const child of item)stack.push(child);continue}
  if(!item||typeof item!=='object')continue
  const row=item as Row
  if((row.type==='image'||row.type==='document')&&row.source&&typeof row.source==='object'){
   const source=row.source as Row
   if(source.type==='base64'&&typeof source.data==='string'){
    const encoded=source.data;if(encoded.length>Math.ceil(maxMedia*4/3)+4||!/^([A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))throw new Error('invalid Claude media')
    const data=Buffer.from(encoded,'base64');if(data.length>maxMedia||data.toString('base64')!==encoded)throw new Error('invalid Claude media')
    const extension=source.media_type==='image/png'?'png':source.media_type==='image/jpeg'?'jpg':source.media_type==='image/webp'?'webp':source.media_type==='application/pdf'?'pdf':'bin'
    if(found.length>=maxMediaCount)throw new Error('Claude media count limit')
    found.push({id:`${messageId}:media:${found.length}`,fileName:`media-${found.length}.${extension}`,data})
   }else missing=true
   continue
  }
  for(const child of Object.values(row))stack.push(child)
 }
 return {found,missing}
}
function scrub(value:unknown):unknown{
 if(Array.isArray(value))return value.map(scrub)
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>{
  if(key==='source'&&['image','document'].includes(String((value as Row).type))&&item&&typeof item==='object'){
   const source=scrub(item) as Row
   if(source.type==='base64'&&typeof source.data==='string')source.data='[ARCHIVED MEDIA]'
   return [key,source]
  }
  if(['input','arguments','args','output','result'].includes(key)&&typeof item==='string'){
   try{const parsed=JSON.parse(item) as unknown;depth(parsed);return [key,parsed&&typeof parsed==='object'?clean(scrub(parsed)):'[REDACTED OPAQUE TOOL VALUE]']}
   catch{return [key,'[REDACTED OPAQUE TOOL VALUE]']}
  }
  return [key,scrub(item)]
 }))
 return value
}
function content(value:unknown):string{if(typeof value==='string')return value
 if(!Array.isArray(value))return ''
 return value.map(item=>{const block=object(item);if(block.type==='text'&&typeof block.text==='string')return block.text
  if(block.type==='tool_result')return content(block.content)
  if(block.type==='tool_use'&&typeof block.name==='string')return `[tool_use ${block.name}]`
  return ''}).filter(Boolean).join('\n')
}
function timestamp(value:unknown){if(typeof value!=='string')return null;const ms=Date.parse(value);return Number.isFinite(ms)?new Date(ms).toISOString():null}
type Parsed={line:number;role:string;text:string;timestamp:string|null;raw:unknown;media:Media[];missing:boolean}
function parsed(data:Buffer,source:string){const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data),lines=text.split('\n')
 if(lines.length-1>maxLines||lines.at(-1)!=='')throw new Error('invalid Claude JSONL framing')
 const rows:Parsed[]=[];let sessionId:string|undefined
 for(let i=0;i<lines.length-1;i++){const row=object(JSON.parse(lines[i]!) as unknown);depth(row)
  if(typeof row.sessionId==='string'){if(sessionId!==undefined&&sessionId!==row.sessionId)throw new Error('mixed Claude session IDs');sessionId=row.sessionId}
  const message=row.message===undefined?undefined:object(row.message),role=message&&typeof message.role==='string'?message.role:typeof row.type==='string'?row.type:''
  if(!role||role.length>256)throw new Error('invalid Claude role')
  const id=`line:${i+1}`,body=message?content(message.content):'';if(Buffer.byteLength(body)>1024*1024)throw new Error('Claude text limit')
  const embedded=media(row,id)
  rows.push({line:i+1,role,text:body,timestamp:timestamp(row.timestamp),raw:clean(scrub(row)),media:embedded.found,missing:embedded.missing})
 }
 if(!rows.length)throw new Error('invalid empty Claude session')
 if(source.split('/').length===2&&sessionId!==undefined&&sessionId!==basename(source,'.jsonl'))throw new Error('Claude session filename mismatch')
 return rows
}
async function* rawBytes(value:unknown){const data=Buffer.from(JSON.stringify(value));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id}
async function* textBytes(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
async function* binaryBytes(value:Buffer){for(let i=0;i<value.length;i+=65536)yield value.subarray(i,i+65536)}
export async function* claudeRecords(inventory:ClaudeInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,attachments:CatalogAttachmentStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 for(let i=start;i<end;i++){signal?.throwIfAborted();const file=inventory.files[i]!
  if(file.unsupported){yield {type:'failure',code:'claude_unsupported_transcript_name',record:file.relative};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  const data=read(inventory.root,file.relative,file.identity);if(data.length!==file.size||hash(data)!==file.digest)throw new Error('Claude source changed')
  let rows:Parsed[],sidecar:unknown
  try{rows=parsed(data,file.relative)
   if(file.sidecar){const sideData=read(inventory.root,file.sidecar.relative,file.sidecar.identity,true)
    if(sideData.length!==file.sidecar.size||hash(sideData)!==file.sidecar.digest)throw new Error('Claude source changed')
    sidecar=object(JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(sideData)) as unknown);depth(sidecar)}
  }catch(error){if(signal?.aborted||!(error instanceof Error)||error.message.startsWith('Claude source changed'))throw error
   yield {type:'failure',code:'invalid_claude_transcript',record:file.relative};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  const conversation=hash(file.relative),title=rows.find(row=>row.role==='user'&&row.text.trim())?.text.trim().slice(0,256)??basename(file.relative,'.jsonl')
  let conversationRaw:string,sealed:{content:string;raw:string;attachments:ExistingAttachment[]}[]
  try{conversationRaw=await raw(chunks,scope,clean(scrub({format:'claude-code-jsonl',source:file.relative,subagentMetadata:sidecar??null,originalBytesRetained:false})),signal);sealed=[]
   for(const row of rows){signal?.throwIfAborted()
    sealed.push({content:(await chunks.putText(scope,textBytes(row.text),{signal})).id,raw:await raw(chunks,scope,row.raw,signal),attachments:[]})}
   for(const [index,row] of rows.entries()){signal?.throwIfAborted()
    for(const item of row.media){const descriptor={id:item.id,fileName:item.fileName,sha256:hash(item.data),size:item.data.length};await attachments.put(scope,descriptor,binaryBytes(item.data),signal);sealed[index]!.attachments.push(descriptor)}}
  }catch(error){if(!(error instanceof ChunkStoreError)||!['invalid_json','invalid_input','budget_exceeded'].includes(error.code))throw error
   yield {type:'failure',code:'invalid_claude_raw',record:file.relative};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  yield {type:'conversation',id:conversation,title,raw:conversationRaw}
  for(const [index,row] of rows.entries()){
   if(row.missing)yield {type:'missing',capability:'attachments',code:'claude_external_media_not_copied'}
   yield {type:'message',conversation,id:`line:${row.line}`,role:row.role,timestamp:row.timestamp,content:sealed[index]!.content,raw:sealed[index]!.raw,attachments:sealed[index]!.attachments}
  }
  yield {type:'missing',capability:'history',code:'claude_other_stores_and_active_branch_not_replayed'}
  yield {type:'conversation-end',id:conversation,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length}
 }
 if(!inventory.files.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
