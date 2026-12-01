import {createHash} from 'node:crypto'
import {constants,closeSync,fstatSync,lstatSync,openSync,readFileSync,readdirSync,realpathSync} from 'node:fs'
import {basename,join,resolve,sep} from 'node:path'
import {parseJsonStream} from './json-stream.ts'
import type {ArchiveChunkStore,ChunkScope} from './chunk-store.ts'
import type {CatalogAttachmentStore} from './catalog-attachments.ts'
import type {ExistingAttachment,RecordInput} from './catalog-types.ts'

export type ClineKind='cline-classic'|'cline-sdk'
export type ClineFile={path:string;relative:string;size:number;digest:string}
export type ClineEntry={id:string;files:readonly ClineFile[]}
export type ClineInventory={entries:readonly ClineEntry[];fingerprint:string;kind:ClineKind;history?:ClineFile}
const maxFile=8*1024*1024,maxFiles=768,maxTotal=64*1024*1024,maxEntries=256
const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex')
const obj=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('invalid Cline record');return v as Record<string,unknown>}
const id=(v:unknown)=>{if(typeof v!=='string'||!v||v.length>4096||v.includes('\0')||Buffer.from(v).toString()!==v)throw new Error('invalid Cline ID');return v}
const text=(v:unknown,max=8*1024*1024)=>{if(typeof v!=='string'||v.length>max)throw new Error('invalid Cline text');return v}
const timestamp=(v:unknown):string|null=>{if(v===undefined||v===null)return null;if(typeof v==='number'&&Number.isSafeInteger(v)&&v>=0)return new Date(v).toISOString();if(typeof v==='string'&&!Number.isNaN(Date.parse(v)))return new Date(v).toISOString();throw new Error('invalid Cline timestamp')}
function directory(path:string){const s=lstatSync(path);if(!s.isDirectory()||s.isSymbolicLink())throw new Error('unsafe Cline directory')}
function file(root:string,parts:string[]):ClineFile{
 let path=root
 for(const part of parts){if(!part||part==='.'||part==='..'||part.includes(sep)||part.includes('\0'))throw new Error('unsafe Cline name');path=join(path,part);if(lstatSync(path).isSymbolicLink())throw new Error('unsafe Cline link')}
 const named=lstatSync(path);if(!named.isFile()||named.size>maxFile)throw new Error('unsafe or oversized Cline file')
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW)
 try{const before=fstatSync(fd);if(!before.isFile()||before.dev!==named.dev||before.ino!==named.ino||before.size!==named.size)throw new Error('Cline source changed');const bytes=readFileSync(fd);const after=fstatSync(fd);if(bytes.length!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs)throw new Error('Cline source changed');return {path,relative:parts.join('/'),size:bytes.length,digest:hash(bytes)}}finally{closeSync(fd)}
}
function optional(root:string,parts:string[]):ClineFile|undefined{try{return file(root,parts)}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e}}
function numericKey(token:string):string{
 const match=/^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token)
 if(!match)throw new Error('invalid Cline numeric value')
 let digits=(match[1]!+(match[2]??'')).replace(/^0+/,'')
 if(!digits)return token.startsWith('-')?'-0':'0'
 let exponent=BigInt(match[3]??'0')-BigInt((match[2]??'').length)
 const trailing=/0+$/.exec(digits)?.[0].length??0
 digits=digits.slice(0,digits.length-trailing);exponent+=BigInt(trailing)
 return `${token.startsWith('-')?'-':''}${digits}e${exponent}`
}
function validateNumbers(source:string){
 const numberPattern=/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
 for(let i=0;i<source.length;){
  if(source[i]==='"'){
   i++;while(i<source.length){if(source[i]==='\\'){i+=2;continue}if(source[i++]==='"')break}
   continue
  }
  if(source[i]==='-'||source[i]>='0'&&source[i]<='9'){
   numberPattern.lastIndex=i;const token=numberPattern.exec(source)?.[0]
   if(!token)throw new Error('invalid Cline numeric value')
   const number=Number(token),roundTrip=JSON.stringify(number)
   if(!Number.isFinite(number)||roundTrip===undefined||numericKey(token)!==numericKey(roundTrip))throw new Error('invalid Cline numeric value')
   i+=token.length;continue
  }
  i++
 }
}
export function clineInventory(root:string,kind:ClineKind):ClineInventory{
 directory(resolve(root));const base=realpathSync(root)
 const entries:ClineEntry[]=[];let files=0,total=0
 const add=(v:ClineEntry)=>{files+=v.files.length;total+=v.files.reduce((n,f)=>n+f.size,0);if(entries.length>=maxEntries||files>maxFiles||total>maxTotal)throw new Error('Cline inventory limit exceeded');entries.push(v)}
 if(kind==='cline-sdk'){
  for(const entry of readdirSync(base,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
   if(entry.isSymbolicLink())throw new Error('unsafe Cline link');if(!entry.isDirectory())continue
   id(entry.name);directory(join(base,entry.name))
   const manifest=optional(base,[entry.name,`${entry.name}.json`]),messages=optional(base,[entry.name,`${entry.name}.messages.json`]),compaction=optional(base,[entry.name,`${entry.name}.compaction.json`])
   if(manifest||messages||compaction)add({id:entry.name,files:[manifest,messages,compaction].filter((x):x is ClineFile=>!!x)})
  }
 }else{
  const tasks=join(base,'tasks');directory(tasks)
  const history=optional(base,['state','taskHistory.json']);if(history) {files++;total+=history.size}
  for(const entry of readdirSync(tasks,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
   if(entry.isSymbolicLink())throw new Error('unsafe Cline link');if(!entry.isDirectory())continue
   id(entry.name);directory(join(tasks,entry.name))
   const ui=optional(base,['tasks',entry.name,'ui_messages.json']),api=optional(base,['tasks',entry.name,'api_conversation_history.json'])
   if(ui||api)add({id:entry.name,files:[ui,api].filter((x):x is ClineFile=>!!x)})
  }
  if(files>maxFiles||total>maxTotal)throw new Error('Cline inventory limit exceeded')
  return {kind,entries,history,fingerprint:hash(JSON.stringify([kind,history?.digest??null,entries.map(e=>[e.id,e.files.map(f=>[f.relative,f.digest])])]))}
 }
 return {kind,entries,fingerprint:hash(JSON.stringify([kind,entries.map(e=>[e.id,e.files.map(f=>[f.relative,f.digest])])]))}
}
function read(file:ClineFile):unknown{
 const fd=openSync(file.path,constants.O_RDONLY|constants.O_NOFOLLOW)
 try{const before=fstatSync(fd);if(!before.isFile()||before.size!==file.size||before.size>maxFile)throw new Error('Cline source changed');const bytes=readFileSync(fd);const after=fstatSync(fd);if(bytes.length!==file.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||hash(bytes)!==file.digest)throw new Error('Cline source changed');const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);validateNumbers(source);return JSON.parse(source)}finally{closeSync(fd)}
}
async function* bytes(v:unknown){const b=Buffer.from(JSON.stringify(v));for(let i=0;i<b.length;i+=65536)yield b.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,v:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(bytes(v),{signal}),{signal})).id}
async function* textChunks(v:string){for(let i=0;i<v.length;i+=16384)yield v.slice(i,i+16384)}
function simpleName(value:string){const name=basename(value).replace(/[^A-Za-z0-9._-]/g,'_');return name.slice(0,256)||'attachment.bin'}
function strictBase64(value:string){if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw new Error('invalid Cline embedded base64');const b=Buffer.from(value,'base64');if(b.length>64*1024*1024||b.toString('base64')!==value)throw new Error('invalid Cline embedded base64');return b}
async function attachment(store:CatalogAttachmentStore,scope:ChunkScope,conversation:string,message:string,ordinal:number,name:string,data:Buffer,signal?:AbortSignal):Promise<ExistingAttachment>{
 const sha256=hash(data),a={id:hash(JSON.stringify([conversation,message,ordinal])),fileName:simpleName(name),sha256,size:data.length}
 await store.put(scope,a,(async function*(){for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)})(),signal);return a
}
function sdkProjection(v:Record<string,unknown>){
 const blocks=typeof v.content==='string'?[{type:'text',text:v.content}]:Array.isArray(v.content)?v.content.map(obj):[]
 const parts:string[]=[];for(const b of blocks){if(b.type==='text'&&typeof b.text==='string')parts.push(b.text);if(b.type==='tool_use')parts.push(`[tool_use ${typeof b.name==='string'?b.name:''}]`);if(b.type==='tool_result'&&typeof b.content==='string')parts.push(b.content)}
 return {blocks,content:parts.join('\n')}
}
function classicProjection(v:Record<string,unknown>){return [typeof v.text==='string'?v.text:'',typeof v.reasoning==='string'?v.reasoning:''].filter(Boolean).join('\n')}
export async function* clineRecords(root:string,inventory:ClineInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,attachments:CatalogAttachmentStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 let historyById=new Map<string,Record<string,unknown>>(),historyInvalid=false
 if(inventory.history){
  try{const rows=read(inventory.history);if(!Array.isArray(rows))throw new Error('invalid classic history index');for(const row of rows){const item=obj(row);historyById.set(id(item.id),item)}}
  catch(error){if(error instanceof SyntaxError||error instanceof Error&&error.message.startsWith('invalid')){historyById=new Map();historyInvalid=true}else throw error}
 }
 if(historyInvalid&&start===0)yield {type:'failure',code:'invalid_cline_index',record:'state/taskHistory.json'}
 if(start===0&&inventory.kind==='cline-classic'){
  const present=new Set(inventory.entries.map(entry=>entry.id))
  for(const key of historyById.keys())if(!present.has(key))yield {type:'failure',code:'missing_cline_task',record:key}
 }
 for(let i=start;i<end;i++){
  signal?.throwIfAborted();const entry=inventory.entries[i]!;let manifest:Record<string,unknown>|undefined,body:Record<string,unknown>[]|undefined,api:unknown,compaction:unknown,payload:Record<string,unknown>|undefined,title=entry.id,kind=inventory.kind
  try{
   const get=(suffix:string)=>entry.files.find(f=>f.relative.endsWith(suffix))
   if(kind==='cline-sdk'){
    const m=get(`/${entry.id}.json`),b=get(`/${entry.id}.messages.json`),c=get(`/${entry.id}.compaction.json`)
    if(!m||!b)throw new Error('missing SDK manifest or transcript')
    manifest=obj(read(m));payload=obj(read(b));if(manifest.version!==1||payload.version!==1||id(manifest.session_id)!==entry.id||id(payload.sessionId)!==entry.id||!Array.isArray(payload.messages))throw new Error('invalid SDK session')
    body=payload.messages.map(obj);if(c){const state=obj(read(c));if(state.version!==1||id(state.sessionId)!==entry.id)throw new Error('invalid SDK compaction');compaction=state}
    const metadata=manifest.metadata;if(metadata&&typeof metadata==='object'&&!Array.isArray(metadata)&&typeof (metadata as Record<string,unknown>).title==='string')title=text((metadata as Record<string,unknown>).title,4096)
   }else{
    const u=get('/ui_messages.json'),a=get('/api_conversation_history.json');if(!u)throw new Error('missing classic UI history')
    const records=read(u);if(!Array.isArray(records))throw new Error('invalid classic UI history');body=records.map(obj);api=a?read(a):undefined
    if(api!==undefined&&!Array.isArray(api))throw new Error('invalid classic API history')
    const meta=historyById.get(entry.id);if(meta&&typeof meta.task==='string')title=text(meta.task,4096)
   }
   if(body.length>100000)throw new Error('Cline message count limit')
   const ids=new Set<string>();for(let j=0;j<body.length;j++){const value=body[j]!,key=kind==='cline-sdk'&&value.id!==undefined?id(value.id):`${kind==='cline-sdk'?'ordinal':'ui'}:${j}`;if(ids.has(key))throw new Error('duplicate Cline message ID');ids.add(key);timestamp(value.ts);if(kind==='cline-sdk'){
    if(!['user','assistant','system','tool'].includes(id(value.role)))throw new Error('invalid Cline role')
    const blocks=sdkProjection(value).blocks
    for(const block of blocks)if(block.type==='file'&&typeof block.content==='string')text(block.content)
   }else{
    if(!['ask','say'].includes(id(value.type)))throw new Error('invalid Cline message type')
    if(value.ask!==undefined&&typeof value.ask!=='string'||value.say!==undefined&&typeof value.say!=='string')throw new Error('invalid Cline message subtype')
   }}
  }catch(error){if(error instanceof SyntaxError||error instanceof TypeError||error instanceof RangeError||error instanceof Error&&/^(invalid|missing|duplicate|Cline message count)/.test(error.message)){
    yield {type:'failure',code:'invalid_cline_record',record:entry.id};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.entries.length};continue
   }throw error}
  // Seal complete source payload and all message bytes before accepting metadata.
  const conversationRaw=await raw(chunks,scope,{format:kind,manifest,transcript:payload,historyItem:historyById.get(entry.id),apiConversationHistory:api,compaction,provenance:{ui:'ordered-native-view',api:'distinct-raw-view',compaction:'sidecar'}},signal)
  const sealed:{id:string;role:string;timestamp:string|null;content:string;raw:string;attachments:ExistingAttachment[]}[]=[]
  for(let j=0;j<body!.length;j++){
   signal?.throwIfAborted();const value=body![j]!,key=kind==='cline-sdk'&&value.id!==undefined?id(value.id):`${kind==='cline-sdk'?'ordinal':'ui'}:${j}`
   const role=kind==='cline-sdk'?id(value.role):`${id(value.type)}:${typeof value.ask==='string'?value.ask:typeof value.say==='string'?value.say:'unspecified'}`
   const rendered=kind==='cline-sdk'?sdkProjection(value):{blocks:[],content:classicProjection(value)}
   const refs:ExistingAttachment[]=[];let missing=false
   if(kind==='cline-sdk')for(const [k,b] of rendered.blocks.entries()){
    if(b.type==='image'&&typeof b.data==='string'){
     try{refs.push(await attachment(attachments,scope,entry.id,key,k,`image-${k}.${String(b.mediaType??'application/octet-stream').split('/').at(-1)}`,strictBase64(b.data),signal))}catch(error){if(error instanceof Error&&error.message==='invalid Cline embedded base64')missing=true;else throw error}
    }else if(b.type==='file'&&typeof b.content==='string'){
     refs.push(await attachment(attachments,scope,entry.id,key,k,typeof b.path==='string'?b.path:`file-${k}.txt`,Buffer.from(b.content),signal))
    }else if(b.type==='media')missing=true
   }
   if(kind==='cline-classic'){
    if(Array.isArray(value.images))for(const [k,image] of value.images.entries()){
     if(typeof image==='string'&&image.startsWith('data:')){const comma=image.indexOf(',');try{refs.push(await attachment(attachments,scope,entry.id,key,k,`image-${k}.bin`,strictBase64(image.slice(comma+1)),signal))}catch(error){if(error instanceof Error&&error.message==='invalid Cline embedded base64')missing=true;else throw error}}
     else missing=true
    }
    if(Array.isArray(value.files)&&value.files.length||Array.isArray(value.media)&&value.media.length)missing=true
   }
   if(missing)yield {type:'missing',capability:'attachments',code:'cline_embedded_media_unavailable'}
   sealed.push({id:key,role,timestamp:timestamp(value.ts),content:(await chunks.putText(scope,textChunks(rendered.content),{signal})).id,raw:await raw(chunks,scope,value,signal),attachments:refs})
  }
  yield {type:'conversation',id:entry.id,title,raw:conversationRaw}
  for(const m of sealed)yield {type:'message',conversation:entry.id,...m}
  yield {type:'conversation-end',id:entry.id,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.entries.length}
 }
 if(!inventory.entries.length&&start===0){yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}}
}
