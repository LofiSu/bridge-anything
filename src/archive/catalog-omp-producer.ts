import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {lstatSync,realpathSync} from 'node:fs'
import {basename,join,parse,resolve,sep} from 'node:path'
import {parseJsonStream} from './json-stream.ts'
import {ChunkStoreError,type ArchiveChunkStore,type ChunkScope} from './chunk-store.ts'
import type {RecordInput} from './catalog-types.ts'
import {clean} from './store.ts'

const hash=(v:Uint8Array|string)=>createHash('sha256').update(v).digest('hex')
const maxFile=8*1024*1024,maxTotal=64*1024*1024,maxFiles=256,maxRecords=512
type File={relative:string;sha256:string;size:number;identity:string}
export type OmpInventory={root:string;files:readonly File[];fingerprint:string}
export const ompAdapterVersion='omp-v19-v3-physical-journal-1'
const readChild=String.raw`
const fs=require('node:fs')
if(process.cwd()!==process.argv[1])process.exit(76)
const name=process.argv[2],max=Number(process.argv[3]);let fd
try{
 fd=fs.openSync(name,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
 const before=fs.fstatSync(fd)
 if(!before.isFile()||before.size>max)process.exit(79)
 const data=Buffer.alloc(before.size);let offset=0
 while(offset<data.length){const n=fs.readSync(fd,data,offset,data.length-offset,offset);if(!n)process.exit(80);offset+=n}
 if(fs.readSync(fd,Buffer.alloc(1),0,1,offset))process.exit(80)
 const after=fs.fstatSync(fd),named=fs.lstatSync(name)
 const identity=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
 if(identity(before)!==identity(after)||identity(before)!==identity(named))process.exit(80)
 process.stdout.write(JSON.stringify({identity:identity(before),size:data.length})+'\n');process.stdout.write(data)
}catch{process.exit(77)}finally{if(fd!==undefined)fs.closeSync(fd)}
`
const scanChild=String.raw`
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path')
if(process.cwd()!==process.argv[1])process.exit(76)
let visited=0,total=0;const files=[]
const identity=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
const root=process.cwd()
function walk(parts,depth){
 if(depth>16)throw Error('depth')
 const current=path.join(root,...parts)
 if(process.cwd()!==current)throw Error('moved')
 for(const item of fs.readdirSync('.',{withFileTypes:true})){
  if(++visited>100000)throw Error('entry')
  const named=fs.lstatSync(item.name),relative=[...parts,item.name].join('/')
  if(named.isSymbolicLink())throw Error('link')
  if(named.isDirectory()){
   process.chdir(item.name)
   if(process.cwd()!==path.join(current,item.name))throw Error('escape')
   walk([...parts,item.name],depth+1)
   process.chdir('..')
   if(process.cwd()!==current)throw Error('moved')
  }
  else if(named.isFile()&&item.name.endsWith('.jsonl')){
   if(files.length>=256)throw Error('count')
   const fd=fs.openSync(item.name,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
   try{
    const before=fs.fstatSync(fd)
    if(!before.isFile()||before.size>8388608)throw Error('file')
    total+=before.size;if(total>67108864)throw Error('total')
    const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(65536);let offset=0
    while(offset<before.size){const n=fs.readSync(fd,buffer,0,Math.min(buffer.length,before.size-offset),offset);if(!n)throw Error('short');hash.update(buffer.subarray(0,n));offset+=n}
    if(fs.readSync(fd,buffer,0,1,offset))throw Error('growth')
    const after=fs.fstatSync(fd),latest=fs.lstatSync(item.name)
    if(process.cwd()!==current||identity(before)!==identity(after)||identity(before)!==identity(latest))throw Error('changed')
    files.push({relative,sha256:hash.digest('hex'),size:before.size,identity:identity(before)})
   }finally{fs.closeSync(fd)}
  }
 }
}
try{walk([],0);files.sort((a,b)=>a.relative<b.relative?-1:a.relative>b.relative?1:0);process.stdout.write(JSON.stringify(files))}catch{process.exit(77)}
`
function rootPath(root:string){const path=resolve(root);let current=parse(path).root
 for(const part of path.slice(current.length).split(sep).filter(Boolean)){current=join(current,part);const s=lstatSync(current);if(!s.isDirectory()||s.isSymbolicLink())throw new Error('unsafe OMP root')}
 return realpathSync(path)}
function read(root:string,file:File|string):{entry:File;data:Buffer}{
 const name=typeof file==='string'?file:file.relative,parts=name.split('/')
 if(parts.some(part=>!part||part==='.'||part==='..'||part.includes('\\')||part.includes('\0')))throw new Error('unsafe OMP path')
 const directory=join(root,...parts.slice(0,-1)),item=parts.at(-1)!
 const result=spawnSync(process.execPath,['-e',readChild,directory,item,String(maxFile)],{cwd:directory,env:{},timeout:15000,maxBuffer:maxFile+4096})
 if(result.error||result.status!==0)throw new Error('unsafe or changed OMP file')
 const lf=result.stdout.indexOf(10);if(lf<0||lf>4096)throw new Error('invalid OMP reader frame')
 const header=JSON.parse(result.stdout.subarray(0,lf).toString('utf8')) as {identity:string;size:number}
 const data=result.stdout.subarray(lf+1),entry={relative:name,sha256:hash(data),size:data.length,identity:header.identity}
 if(header.size!==data.length||typeof file!=='string'&&file.sha256!==entry.sha256||typeof file!=='string'&&file.identity!==entry.identity)throw new Error('OMP source changed')
 return {entry,data}
}
export function ompInventory(configuredRoot:string):OmpInventory{
 const root=rootPath(configuredRoot)
 const result=spawnSync(process.execPath,['-e',scanChild,root],{cwd:root,env:{},timeout:60000,maxBuffer:131072})
 if(result.error||result.status!==0)throw new Error('unsafe OMP inventory')
 const files=JSON.parse(result.stdout.toString('utf8')) as File[]
 if(!Array.isArray(files)||files.length>maxFiles||files.reduce((sum,file)=>sum+file.size,0)>maxTotal)throw new Error('invalid OMP inventory')
 return {root,files,fingerprint:hash(JSON.stringify([root,files.map(({relative,sha256})=>[relative,sha256])]))}
}
const object=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('invalid OMP record');return v as Record<string,unknown>}
const validString=(v:unknown,max:number,empty=false):v is string=>typeof v==='string'&&(empty||v.length>0)&&v.length<=max&&!v.includes('\0')&&Buffer.from(v).toString('utf8')===v
const id=(v:unknown,max=4096)=>{if(!validString(v,max))throw new Error('invalid OMP identifier');return v}
const titleString=(v:unknown)=>{if(!validString(v,4096,true))throw new Error('invalid OMP title');return v}
const fieldText=(v:unknown)=>{if(typeof v!=='string'||Buffer.byteLength(v)>1048576)throw new Error('invalid OMP text');return v}
const valueText=(v:unknown)=>{if(typeof v==='string')return v;if(!Array.isArray(v))throw new Error('invalid OMP content');return v.map(x=>{const b=object(x);return b.type==='text'&&typeof b.text==='string'?b.text:''}).filter(Boolean).join('\n')}
const when=(v:unknown)=>{if(typeof v!=='string'||Number.isNaN(Date.parse(v)))throw new Error('invalid OMP timestamp');return new Date(v).toISOString()}
type Message={id:string;role:string;timestamp:string|null;content:string;raw:Record<string,unknown>}
function parseSession(data:Buffer,sourceFile:string){
 const input=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)
 const lines=input.split(/\r?\n/);if(lines.at(-1)==='')lines.pop()
 if(!lines.length||lines.length>maxRecords+4||lines.some(line=>!line.trim()))throw new Error('invalid OMP lines')
 const records=lines.map(line=>object(JSON.parse(line)))
 const titleSlot=records[0]?.type==='title'?records.shift():undefined
 if(titleSlot&&(titleSlot.v!==1||!validString(titleSlot.title,4096,true)||typeof titleSlot.updatedAt!=='string'||typeof titleSlot.pad!=='string'||
   titleSlot.source!==undefined&&!['auto','user'].includes(String(titleSlot.source))||Buffer.byteLength(lines[0]!)!==255))throw new Error('invalid OMP title slot')
 const header=records.shift();if(!header||header.type!=='session'||header.version!==3)throw new Error('unsupported OMP session version')
 const nativeId=id(header.id),fileId=hash(sourceFile),conversation=`${nativeId}#file:${fileId}`
 let title=titleSlot?titleString(titleSlot.title):header.title===undefined?titleString(basename(sourceFile,'.jsonl')):titleString(header.title)
 const messages:Message[]=[],used=new Set<string>();let media=false
 for(const entry of records){
  if(entry.type==='session')throw new Error('mixed OMP sessions')
  if(entry.type==='title_change'&&entry.title!==undefined){const historical=titleString(entry.title);if(!titleSlot)title=historical}
  if(entry.type==='session_info'&&entry.name!==undefined){const historical=titleString(entry.name);if(!titleSlot)title=historical}
  if(!['message','custom_message','compaction','branch_summary'].includes(String(entry.type)))continue
  const key=id(entry.id),role=entry.type==='message'?id(object(entry.message).role,256):String(entry.type)
  if(used.has(key))throw new Error('duplicate OMP entry');used.add(key)
  let content=''
  if(entry.type==='message'){
   const payload=object(entry.message)
   if(role==='bashExecution')content=`${fieldText(payload.command)}\n${fieldText(payload.output)}`
   else if(role==='pythonExecution')content=`${fieldText(payload.code)}\n${fieldText(payload.output)}`
   else if(role==='fileMention'){const files=payload.files;if(!Array.isArray(files))throw new Error('invalid OMP files');content=files.map(item=>{const f=object(item);return typeof f.content==='string'?f.content:''}).filter(Boolean).join('\n');media=media||files.length>0}
   else if(role==='branchSummary'||role==='compactionSummary')content=fieldText(payload.summary)
   else content=valueText(payload.content)
   if(JSON.stringify(payload).includes('blob:sha256:')||JSON.stringify(payload).includes('"type":"image"'))media=true
  }else if(entry.type==='custom_message')content=valueText(entry.content)
  else content=fieldText(entry.summary)
  if(Buffer.byteLength(content)>1048576)throw new Error('OMP text limit')
  messages.push({id:key,role,timestamp:entry.timestamp===undefined?null:when(entry.timestamp),content,raw:entry})
 }
 if(title.length>4096||messages.length>maxRecords)throw new Error('OMP conversation limit')
 return {id:conversation,title,messages,raw:clean({format:'omp',nativeConversationId:nativeId,sourceFile,records:[...(titleSlot?[titleSlot]:[]),header,...records]}),media}
}
async function* rawBytes(value:unknown){const b=Buffer.from(JSON.stringify(value));for(let i=0;i<b.length;i+=65536)yield b.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id}
async function* textChunks(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
export async function* ompRecords(root:string,inventory:OmpInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 if(rootPath(root)!==inventory.root)throw new Error('OMP source changed')
 if(start===0)yield {type:'missing',capability:'attachments',code:'omp_external_artifacts_not_copied'}
 for(let i=start;i<end;i++){
  signal?.throwIfAborted();const file=inventory.files[i]!
  let session:ReturnType<typeof parseSession>
  try{session=parseSession(read(inventory.root,file).data,file.relative)}catch(error){if(error instanceof Error&&/changed|unsafe OMP/.test(error.message))throw error
   yield {type:'failure',code:'invalid_omp_source',record:file.relative};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  let conversationRaw:string,sealed:{content:string;raw:string}[]
  try{conversationRaw=await raw(chunks,scope,session.raw,signal);sealed=[]
   for(const message of session.messages){signal?.throwIfAborted();sealed.push({content:(await chunks.putText(scope,textChunks(message.content),{signal})).id,raw:await raw(chunks,scope,clean(message.raw),signal)})}
  }catch(error){if(!(error instanceof ChunkStoreError)||!['invalid_json','invalid_input','budget_exceeded'].includes(error.code))throw error
   yield {type:'failure',code:'invalid_omp_raw',record:file.relative};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  yield {type:'conversation',id:session.id,title:session.title,raw:conversationRaw}
  for(const [j,message] of session.messages.entries())yield {type:'message',conversation:session.id,id:message.id,role:message.role,timestamp:message.timestamp,content:sealed[j]!.content,raw:sealed[j]!.raw}
  yield {type:'conversation-end',id:session.id,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length}
 }
 if(!inventory.files.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
