import {createHash} from 'node:crypto'
import {constants,closeSync,fstatSync,lstatSync,openSync,readSync,readdirSync,realpathSync} from 'node:fs'
import {basename,join,parse,resolve,sep} from 'node:path'
import {parseJsonStream} from './json-stream.ts'
import {ChunkStoreError,type ArchiveChunkStore,type ChunkScope} from './chunk-store.ts'
import {CatalogAttachmentStore} from './catalog-attachments.ts'
import type {ExistingAttachment,RecordInput} from './catalog-types.ts'
import {clean} from './store.ts'

const hash=(v:Uint8Array|string)=>createHash('sha256').update(v).digest('hex')
const maxFile=16*1024*1024,maxTotal=128*1024*1024,maxSessions=256,maxMessages=10000,maxAttachment=8*1024*1024
const id=(v:unknown,max=4096):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&!v.includes('\0')&&Buffer.from(v).toString('utf8')===v
const object=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('invalid Vibe object');return v as Record<string,unknown>}
function rootPath(root:string){const path=resolve(root);let current=parse(path).root
 for(const part of path.slice(current.length).split(sep).filter(Boolean)){const p=lstatSync(current);if((p.mode&0o022)!==0&&!(p.uid===0&&(p.mode&0o1000)!==0))throw new Error('unsafe Vibe ancestor');current=join(current,part);const s=lstatSync(current);if(!s.isDirectory()||s.isSymbolicLink())throw new Error('unsafe Vibe directory')}
 const stat=lstatSync(path);if((stat.mode&0o077)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw new Error('Vibe source root must be private')
 if(realpathSync(path)!==path)throw new Error('unsafe Vibe directory');return path}
function privateDir(path:string){const s=lstatSync(path);if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)!==0||typeof process.getuid==='function'&&s.uid!==process.getuid())throw new Error('unsafe Vibe session directory')}
function read(root:string,name:string,max=maxFile){const path=join(root,name),named=lstatSync(path)
 if(!named.isFile()||named.isSymbolicLink()||named.size>max)throw new Error('unsafe Vibe file')
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{const before=fstatSync(fd);if(!before.isFile()||before.size!==named.size||before.ino!==named.ino||before.dev!==named.dev)throw new Error('Vibe file changed')
  const data=Buffer.alloc(before.size);for(let at=0;at<data.length;){const n=readSync(fd,data,at,data.length-at,at);if(!n)throw new Error('Vibe file changed');at+=n}
  if(readSync(fd,Buffer.alloc(1),0,1,data.length))throw new Error('Vibe file changed')
  const after=fstatSync(fd),final=lstatSync(path);if(after.ino!==before.ino||after.dev!==before.dev||after.size!==before.size||after.mtimeMs!==before.mtimeMs||final.ino!==before.ino||final.dev!==before.dev)throw new Error('Vibe file changed')
  return data
 }finally{closeSync(fd)}}
type File={name:string;nativeId:string|null;meta:string;messages:string;images:readonly [string,string][];size:number}
export type VibeInventory={root:string;files:readonly File[];fingerprint:string}
export const vibeAdapterVersion='vibe-0634fdb-legacy-folder-1'
export function vibeInventory(configuredRoot:string):VibeInventory{const root=rootPath(configuredRoot),files:File[]=[];let total=0,visited=0
 for(const entry of readdirSync(root,{withFileTypes:true})){
  if(++visited>4096||entry.isSymbolicLink())throw new Error('unsafe Vibe source entry')
  if(!entry.name.startsWith('session_'))continue
  if(!entry.isDirectory()||files.length>=maxSessions)throw new Error('unsafe Vibe session entry')
  const directory=join(root,entry.name);privateDir(directory)
  let meta:Buffer,messages:Buffer
  try{meta=read(directory,'meta.json');messages=read(directory,'messages.jsonl')}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error}
  const images:[string,string][]=[],imageDir=join(directory,'attachments')
  let imageEntries:string[]
  try{privateDir(imageDir);imageEntries=readdirSync(imageDir)}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;imageEntries=[]}
  if(imageEntries.length>256)throw new Error('Vibe image count limit')
  for(const imageName of imageEntries){if(!/^[a-f0-9]{40}\.(png|jpe?g|gif|webp)$/i.test(imageName))continue
   const bytes=read(imageDir,imageName,maxAttachment);total+=bytes.length;if(total>maxTotal)throw new Error('Vibe source size limit');images.push([imageName,hash(bytes)])}
  images.sort((a,b)=>a[0].localeCompare(b[0]))
  total+=meta.length+messages.length;if(total>maxTotal)throw new Error('Vibe source size limit')
  let nativeId:string|null=null;try{const m=object(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(meta)));if(id(m.session_id,256))nativeId=m.session_id}catch{}
  files.push({name:entry.name,nativeId,meta:hash(meta),messages:hash(messages),images,size:meta.length+messages.length})
 }
 files.sort((a,b)=>a.name.localeCompare(b.name))
 return {root,files,fingerprint:hash(JSON.stringify([root,files]))}
}
type Media={id:string;fileName:string;data:Buffer}
type Message={id:string;role:string;content:string;raw:unknown;media:Media[];missing:boolean}
function content(v:unknown){if(typeof v==='string')return v;if(v===null||v===undefined)return '';if(!Array.isArray(v))throw new Error('invalid Vibe content')
 return v.map(p=>{const row=object(p);return typeof row.text==='string'?row.text:''}).filter(Boolean).join('\n')}
function media(row:Record<string,unknown>,directory:string,messageId:string,expected:ReadonlyMap<string,string>,budget:number){const images=row.images;if(images===null||images===undefined)return {media:[] as Media[],missing:false}
 if(!Array.isArray(images)||images.length>64)throw new Error('invalid Vibe images')
 const found:Media[]=[];let missing=false,used=0
 for(const [index,value] of images.entries()){const image=object(value),source=image.source===undefined?image:object(image.source)
  if(used>=budget)throw new Error('invalid Vibe media budget')
  if(!id(image.alias,256)||typeof image.mime_type!=='string'||image.mime_type.length>256)throw new Error('invalid Vibe image')
  let data:Buffer|undefined
  if(source.kind==='inline'||source.data!==undefined){const encoded=source.data;if(typeof encoded!=='string'||encoded.length>maxAttachment*4/3+4||!/^([A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))throw new Error('invalid Vibe inline image');data=Buffer.from(encoded,'base64');if(data.length>maxAttachment||data.toString('base64')!==encoded)throw new Error('invalid Vibe inline image')}
  else if(source.kind==='file'||source.path!==undefined){if(typeof source.path!=='string'){missing=true;continue}
   const attachments=join(directory,'attachments'),path=resolve(source.path)
   if(path!==join(attachments,basename(path))||!(/^[a-f0-9]{40}\.(png|jpe?g|gif|webp)$/i).test(basename(path))){missing=true;continue}
   try{privateDir(attachments);data=read(attachments,basename(path),maxAttachment)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT'){missing=true;continue}throw error}
   if(expected.get(basename(path))!==hash(data))throw new Error('Vibe source changed')
  }else{missing=true;continue}
  used+=data.length;if(used>budget)throw new Error('invalid Vibe media budget')
  found.push({id:`${messageId}:image:${index}`,fileName:image.alias,data})
 }
 return {media:found,missing}
}
function scrubRaw(value:unknown):unknown{if(Array.isArray(value))return value.map(scrubRaw)
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,entry])=>{if(key==='arguments'&&typeof entry==='string'){try{const parsed=JSON.parse(entry) as unknown;return [key,parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?clean(parsed):'[REDACTED OPAQUE INPUT]']}catch{return [key,'[REDACTED OPAQUE INPUT]']}}return [key,scrubRaw(entry)]}))
 return value}
function parseSession(inventory:VibeInventory,file:File){const directory=join(inventory.root,file.name);privateDir(directory)
 const metaBytes=read(directory,'meta.json'),messageBytes=read(directory,'messages.jsonl')
 if(hash(metaBytes)!==file.meta||hash(messageBytes)!==file.messages)throw new Error('Vibe source changed')
 const decode=(data:Buffer)=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)
 const meta=object(JSON.parse(decode(metaBytes)));if(!id(meta.session_id,256))throw new Error('invalid Vibe session ID')
 const lines=decode(messageBytes).split('\n');if(lines.at(-1)==='')lines.pop()
 if(lines.length>maxMessages||(!lines.length&&meta.total_messages!==0))throw new Error('invalid Vibe messages')
 const messages:Message[]=[],used=new Set<string>(),expected=new Map(file.images);let totalMedia=0
 for(const [index,line] of lines.entries()){if(!line)throw new Error('invalid Vibe JSONL line');const row=object(JSON.parse(line))
  if(!['system','user','assistant','tool'].includes(String(row.role)))throw new Error('invalid Vibe role')
  const key=id(row.message_id,256)?row.message_id:`line:${index}:${hash(line).slice(0,16)}`
  const messageId=used.has(key)?`${key}#line:${index}`:key;used.add(messageId)
  const body=content(row.content),reasoning=content(row.reasoning_content),projected=[body,reasoning].filter(Boolean).join('\n')
  if(Buffer.byteLength(projected)>1048576)throw new Error('Vibe text limit')
  const image=media(row,directory,messageId,expected,16*1024*1024-totalMedia)
  totalMedia+=image.media.reduce((n,item)=>n+item.data.length,0);if(totalMedia>16*1024*1024)throw new Error('invalid Vibe media budget')
  messages.push({id:messageId,role:String(row.role),content:projected,raw:clean(scrubRaw(row)),media:image.media,missing:image.missing||Array.isArray(row.resources)&&row.resources.length>0})
 }
 return {id:`${meta.session_id as string}#file:${hash(file.name).slice(0,16)}`,title:id(meta.title)?meta.title:meta.session_id as string,raw:clean({format:'vibe-legacy-folder',meta,sourceDirectory:file.name}),messages}
}
async function* rawBytes(value:unknown){const data=Buffer.from(JSON.stringify(value));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id}
async function* textChunks(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
async function* binaryChunks(value:Buffer){for(let i=0;i<value.length;i+=65536)yield value.subarray(i,i+65536)}
export async function* vibeRecords(inventory:VibeInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,attachments:CatalogAttachmentStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 for(let i=start;i<end;i++){signal?.throwIfAborted();const file=inventory.files[i]!
  const prior=inventory.files.slice(0,i).filter(candidate=>file.nativeId!==null&&candidate.nativeId===file.nativeId)
  const same=prior.some(candidate=>candidate.meta===file.meta&&candidate.messages===file.messages&&JSON.stringify(candidate.images)===JSON.stringify(file.images))
  if(same){yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  if(prior.length)yield {type:'failure',code:'conflicting_vibe_legacy_snapshot',record:file.name}
  let session:ReturnType<typeof parseSession>
  try{session=parseSession(inventory,file)}catch(error){if(!(error instanceof SyntaxError)&&!(error instanceof Error&&/^invalid Vibe/.test(error.message)))throw error
   yield {type:'failure',code:'invalid_vibe_session',record:file.name};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  let convRaw:string,sealed:{content:string;raw:string;attachments:ExistingAttachment[];missing:boolean}[]
  try{convRaw=await raw(chunks,scope,session.raw,signal);sealed=[]
   for(const message of session.messages){const refs:ExistingAttachment[]=[]
    for(const item of message.media){const descriptor={id:item.id,fileName:item.fileName,sha256:hash(item.data),size:item.data.length}
     await attachments.put(scope,descriptor,binaryChunks(item.data),signal);refs.push(descriptor)}
    sealed.push({content:(await chunks.putText(scope,textChunks(message.content),{signal})).id,raw:await raw(chunks,scope,message.raw,signal),attachments:refs,missing:message.missing})}
  }catch(error){if(!(error instanceof ChunkStoreError)||!['invalid_json','invalid_input','budget_exceeded'].includes(error.code))throw error
   yield {type:'failure',code:'invalid_vibe_raw',record:file.name};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  yield {type:'conversation',id:session.id,title:session.title,raw:convRaw}
  for(const [j,message] of session.messages.entries()){if(sealed[j]!.missing)yield {type:'missing',capability:'attachments',code:'vibe_external_resource_not_copied'}
   yield {type:'message',conversation:session.id,id:message.id,role:message.role,timestamp:null,content:sealed[j]!.content,raw:sealed[j]!.raw,attachments:sealed[j]!.attachments}}
  yield {type:'conversation-end',id:session.id,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length}
 }
 if(!inventory.files.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
