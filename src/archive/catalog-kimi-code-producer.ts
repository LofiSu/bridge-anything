import {createHash} from 'node:crypto'
import {constants,closeSync,fstatSync,lstatSync,openSync,readdirSync,readSync,type Stats} from 'node:fs'
import {join,parse,resolve,sep} from 'node:path'
import {parseJsonStream} from './json-stream.ts'
import {clean} from './store.ts'
import {type ArchiveChunkStore,type ChunkScope} from './chunk-store.ts'
import {CatalogAttachmentStore} from './catalog-attachments.ts'
import type {ExistingAttachment,RecordInput} from './catalog-types.ts'

const digest=(data:Uint8Array|string)=>createHash('sha256').update(data).digest('hex')
const maxWire=32*1024*1024,maxBlob=8*1024*1024,maxTotal=128*1024*1024,maxAgents=512,maxEntries=8192,maxLines=20000
const name=/^[A-Za-z0-9_.-]{1,256}$/
const blobName=/^[a-f0-9]{64}$/
const identity=(stat:Stats)=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':')
type File={relative:string;size:number;identity:string;sha256:string}
type Agent={workspace:string;session:string;agent:string;state:File;wire:File;blobs:Readonly<Record<string,File>>}
export type KimiCodeInventory={root:string;agents:readonly Agent[];index:File|null;issues:readonly string[];fingerprint:string}
export const kimiCodeAdapterVersion='kimi-code-wire-1.5-c2dcfe7-1'
function directory(path:string){const stat=lstatSync(path)
 if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o022)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw new Error('unsafe Kimi Code directory')
 return identity(stat)
}
function rootPath(configured:string){const root=resolve(configured);let current=parse(root).root
 for(const part of root.slice(current.length).split(sep).filter(Boolean)){const parent=lstatSync(current)
  if((parent.mode&0o022)!==0&&!(parent.uid===0&&(parent.mode&0o1000)!==0))throw new Error('unsafe Kimi Code ancestor')
  current=join(current,part);const child=lstatSync(current)
  if(!child.isDirectory()||child.isSymbolicLink())throw new Error('unsafe Kimi Code ancestor')
 }
 directory(root);return root
}
function read(root:string,relative:string,limit:number,expected?:File):Buffer{
 const parts=relative.split('/');if(parts.some(part=>!name.test(part)&&!blobName.test(part)))throw new Error('invalid Kimi Code path')
 let parent=root;const ancestors=[{path:root,id:directory(root)}]
 for(const part of parts.slice(0,-1)){parent=join(parent,part);ancestors.push({path:parent,id:directory(parent)})}
 const path=join(parent,parts.at(-1)!),before=lstatSync(path)
 if(!before.isFile()||before.isSymbolicLink()||before.size>limit||expected&&identity(before)!==expected.identity)throw new Error('Kimi Code source changed or unsafe')
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{const opened=fstatSync(fd);if(identity(opened)!==identity(before))throw new Error('Kimi Code source changed')
  const data=Buffer.alloc(opened.size)
  for(let at=0;at<data.length;){const count=readSync(fd,data,at,data.length-at,at);if(!count)throw new Error('Kimi Code source changed');at+=count}
  if(identity(fstatSync(fd))!==identity(opened)||identity(lstatSync(path))!==identity(opened)||ancestors.some(entry=>directory(entry.path)!==entry.id))throw new Error('Kimi Code source changed')
  if(expected&&(data.length!==expected.size||digest(data)!==expected.sha256))throw new Error('Kimi Code source changed')
  return data
 }finally{closeSync(fd)}
}
function file(root:string,relative:string,limit:number):File{const path=join(root,...relative.split('/')),before=lstatSync(path),data=read(root,relative,limit),after=lstatSync(path)
 if(identity(before)!==identity(after))throw new Error('Kimi Code source changed')
 return {relative,size:data.length,identity:identity(after),sha256:digest(data)}
}
export function kimiCodeInventory(configured:string,signal?:AbortSignal):KimiCodeInventory{
 const root=rootPath(configured),agents:Agent[]=[],issues:string[]=[];let entries=0,total=0
 const listing=(relative:string)=>{const path=join(root,...relative.split('/'));directory(path)
  const found=readdirSync(path,{withFileTypes:true});entries+=found.length;if(entries>maxEntries)throw new Error('Kimi Code entry limit')
  if(found.some(item=>item.isSymbolicLink()))throw new Error('unsafe Kimi Code link')
  return found
 }
 const add=(relative:string,limit:number)=>{const found=file(root,relative,limit);total+=found.size;if(total>maxTotal)throw new Error('Kimi Code inventory limit');return found}
 const rootEntries=listing('.')
 const index=rootEntries.some(item=>item.name==='session_index.jsonl'&&item.isFile())?add('session_index.jsonl',8*1024*1024):null
 for(const workspace of listing('sessions')){signal?.throwIfAborted();if(!workspace.isDirectory())continue;if(!name.test(workspace.name))throw new Error('invalid Kimi Code workspace')
  for(const session of listing(`sessions/${workspace.name}`)){if(!session.isDirectory())continue;if(!name.test(session.name))throw new Error('invalid Kimi Code session')
   const base=`sessions/${workspace.name}/${session.name}`,files=listing(base)
   if(!files.some(item=>item.name==='state.json'&&item.isFile())||!files.some(item=>item.name==='agents'&&item.isDirectory())){issues.push(base);continue}
   const state=add(`${base}/state.json`,1024*1024)
   for(const agent of listing(`${base}/agents`)){if(!agent.isDirectory())continue;if(!name.test(agent.name)||agents.length>=maxAgents)throw new Error('Kimi Code agent limit')
    const agentBase=`${base}/agents/${agent.name}`,agentFiles=listing(agentBase)
    if(!agentFiles.some(item=>item.name==='wire.jsonl'&&item.isFile())){issues.push(agentBase);continue}
    const wire=add(`${agentBase}/wire.jsonl`,maxWire),blobs:Record<string,File>={}
    if(agentFiles.some(item=>item.name==='blobs'&&item.isDirectory()))for(const blob of listing(`${agentBase}/blobs`)){
     if(!blob.isFile()||!blobName.test(blob.name))throw new Error('invalid Kimi Code blob')
     const relative=`${agentBase}/blobs/${blob.name}`,stat=lstatSync(join(root,...relative.split('/')))
     blobs[blob.name]={relative,size:stat.size,identity:identity(stat),sha256:blob.name}
    }
    agents.push({workspace:workspace.name,session:session.name,agent:agent.name,state,wire,blobs})
   }
  }
 }
 agents.sort((a,b)=>a.wire.relative.localeCompare(b.wire.relative))
 return {root,agents,index,issues,fingerprint:digest(JSON.stringify([root,index,agents,issues]))}
}
type Row=Record<string,unknown>
const object=(value:unknown):Row=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('invalid Kimi Code record');return value as Row}
function depth(value:unknown){const stack=[{value,level:0}];let count=0
 while(stack.length){const item=stack.pop()!;if(++count>200000||item.level>64)throw new Error('invalid Kimi Code depth');if(item.value&&typeof item.value==='object')for(const child of Object.values(item.value))stack.push({value:child,level:item.level+1})}
}
function decoded(data:Buffer){return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)}
function timestamp(value:unknown){if(typeof value!=='number'||!Number.isFinite(value)||value<0)return null;const date=new Date(value);return Number.isNaN(date.valueOf())?null:date.toISOString()}
function textParts(value:unknown):string{if(typeof value==='string')return value;if(!Array.isArray(value))return ''
 return value.flatMap(part=>{if(!part||typeof part!=='object')return [];const row=part as Row;return row.type==='text'&&typeof row.text==='string'?[row.text]:[]}).join('\n')
}
function content(row:Row):string{if(row.type==='context.append_message'){const message=object(row.message);return textParts(message.content)}
 if(row.type==='context.append_loop_event'){const event=object(row.event)
  if(event.type==='content.part')return textParts([event.part])
  if(event.type==='tool.call')return typeof event.name==='string'?`[tool.call ${event.name}]`:''
  if(event.type==='tool.result'){const result=object(event.result);return textParts(result.output)}
 }
 return ''
}
function scrub(value:unknown):unknown{
 if(Array.isArray(value))return value.map(scrub)
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>{
  if(['input','arguments','args','output','result'].includes(key)&&typeof item==='string'){
   try{const parsed=JSON.parse(item) as unknown;depth(parsed);return [key,parsed&&typeof parsed==='object'?clean(scrub(parsed)):'[REDACTED OPAQUE TOOL VALUE]']}
   catch{return [key,'[REDACTED OPAQUE TOOL VALUE]']}
  }
  if(key==='url'&&typeof item==='string'&&item.startsWith('data:'))return [key,'[ARCHIVED INLINE MEDIA]']
  return [key,scrub(item)]
 }))
 return value
}
type Media={id:string;fileName:string;data:Buffer}
function media(row:Row,agent:Agent,line:number,loadBlob:(blob:File)=>Buffer|undefined){const found:Media[]=[],references=new Set<string>();let missing=false
 const stack:unknown[]=[row];let visited=0
 while(stack.length){const item=stack.pop();if(++visited>200000)throw new Error('Kimi Code media traversal limit')
  if(Array.isArray(item)){for(const child of item)stack.push(child);continue}
  if(!item||typeof item!=='object')continue
  const value=item as Row
  for(const key of ['imageUrl','audioUrl','videoUrl']){const field=value[key];if(!field||typeof field!=='object'||Array.isArray(field))continue
   const url=(field as Row).url;if(typeof url!=='string')continue
   let data:Buffer|undefined
   const ref=/^blobref:[^;]{1,128};([a-f0-9]{64})$/.exec(url)
   if(ref){const blob=agent.blobs[ref[1]!];if(blob){data=loadBlob(blob);if(!data)missing=true}else missing=true}
   else if(/^data:[^;,]{1,128};base64,/.test(url)){const encoded=url.slice(url.indexOf(',')+1);if(encoded.length>Math.ceil(maxBlob*4/3)+4||!/^([A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))throw new Error('invalid Kimi Code media');data=Buffer.from(encoded,'base64');if(data.toString('base64')!==encoded)throw new Error('invalid Kimi Code media')}
   else missing=true
   if(data){if(data.length>maxBlob||found.length>=128)throw new Error('Kimi Code media limit');const sha=digest(data);if(!references.has(sha)){references.add(sha);found.push({id:`line:${line}:media:${found.length}`,fileName:`media-${found.length}.bin`,data})}}
  }
  for(const child of Object.values(value))stack.push(child)
 }
 return {found,missing}
}
async function* rawBytes(value:unknown){const data=Buffer.from(JSON.stringify(clean(scrub(value))));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id}
async function* textBytes(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
async function* binaryBytes(value:Buffer){for(let i=0;i<value.length;i+=65536)yield value.subarray(i,i+65536)}
export async function* kimiCodeRecords(inventory:KimiCodeInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,attachments:CatalogAttachmentStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 const indexRows:Row[]=[];let invalidIndexLines=0
 if(inventory.index){const data=read(inventory.root,inventory.index.relative,8*1024*1024,inventory.index)
  for(const line of decoded(data).split(/\r?\n/)){if(!line.trim())continue;try{const row=object(JSON.parse(line));depth(row);indexRows.push(row)}catch{invalidIndexLines++}}
 }
 if(start===0&&invalidIndexLines)yield {type:'failure',code:'invalid_kimi_code_session_index',record:String(invalidIndexLines)}
 if(start===0)for(const issue of inventory.issues)yield {type:'failure',code:'incomplete_kimi_code_session',record:issue}
 const blobCache=new Map<string,Buffer>();let cachedBytes=0,readBytes=0
 const loadBlob=(blob:File):Buffer|undefined=>{
  const cached=blobCache.get(blob.relative);if(cached)return cached
  if(blob.size>maxBlob)return undefined
  if(readBytes+blob.size>512*1024*1024)throw new Error('Kimi Code blob read budget')
  let data:Buffer
  try{data=read(inventory.root,blob.relative,maxBlob,blob)}catch{throw new Error('Kimi Code source changed')}
  readBytes+=data.length
  if(digest(data)!==blob.sha256)throw new Error('Kimi Code source changed')
  if(cachedBytes+data.length<=32*1024*1024){blobCache.set(blob.relative,data);cachedBytes+=data.length}
  return data
 }
 for(let i=start;i<end;i++){signal?.throwIfAborted();const agent=inventory.agents[i]!,source=agent.wire.relative
  const stateData=read(inventory.root,agent.state.relative,1024*1024,agent.state),wireData=read(inventory.root,source,maxWire,agent.wire)
  let state:Row,rows:Row[]
  try{state=object(JSON.parse(decoded(stateData)));depth(state)
   const lines=decoded(wireData).split('\n');if(lines.at(-1)!==''||lines.length-1>maxLines)throw new Error('invalid Kimi Code JSONL framing')
   rows=lines.slice(0,-1).map(line=>{const row=object(JSON.parse(line));depth(row);return row})
   const header=rows[0];if(header?.type!=='metadata'||header.protocol_version!=='1.5'||header.min_protocol_version&&header.min_protocol_version!=='1.5')throw new Error('unsupported Kimi Code wire version')
  }catch(error){if(error instanceof Error&&error.message.startsWith('Kimi Code source changed'))throw error
   yield {type:'failure',code:'invalid_kimi_code_session',record:source};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.agents.length};continue}
  const suggested=typeof state.title==='string'?state.title.trim().slice(0,4096):''
  const conversation=digest(source),title=suggested&&!suggested.includes('\0')&&Buffer.from(suggested).toString()===suggested?suggested:`${agent.session} (${agent.agent})`
  const indexMetadata=indexRows.filter(row=>row.sessionId===agent.session)
  yield {type:'conversation',id:conversation,title,raw:await raw(chunks,scope,{format:'kimi-code-wire-1.5',source,state,agent:agent.agent,sessionIndex:indexMetadata,originalBytesRetained:false},signal)}
  let missing=false
  for(const [index,row] of rows.entries()){signal?.throwIfAborted();const line=index+1,id=`line:${line}`
   let body:string,extracted:ReturnType<typeof media>
   try{body=content(row);if(Buffer.byteLength(body)>1024*1024)throw new Error('Kimi Code text limit')
    const role=row.type==='context.append_message'?object(row.message).role:row.type
    if(typeof role!=='string'||role.length<1||role.length>256||role.includes('\0')||Buffer.from(role).toString()!==role)throw new Error('invalid Kimi Code role')
    extracted=media(row,agent,line,loadBlob)}
   catch(error){if(error instanceof Error&&(/Kimi Code source changed|Kimi Code blob read budget/.test(error.message)))throw error
    yield {type:'failure',code:'invalid_kimi_code_event',record:`${source}:${line}`};continue}
   const descriptors:ExistingAttachment[]=[];missing||=extracted.missing
   for(const item of extracted.found){const sha=digest(item.data),descriptor={id:item.id,fileName:item.fileName,sha256:sha,size:item.data.length};await attachments.put(scope,descriptor,binaryBytes(item.data),signal);descriptors.push(descriptor)}
   yield {type:'message',conversation,id,role:row.type==='context.append_message'&&row.message&&typeof row.message==='object'&&typeof (row.message as Row).role==='string'?(row.message as Row).role as string:typeof row.type==='string'?row.type:'event',timestamp:timestamp(row.time),content:(await chunks.putText(scope,textBytes(body),{signal})).id,raw:await raw(chunks,scope,row,signal),attachments:descriptors}
  }
  if(missing)yield {type:'missing',capability:'attachments',code:'kimi_code_external_media_unavailable'}
  yield {type:'conversation-end',id:conversation,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.agents.length}
 }
 if(!inventory.agents.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
