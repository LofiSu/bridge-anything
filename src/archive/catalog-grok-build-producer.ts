import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {lstatSync,realpathSync} from 'node:fs'
import {join,parse,resolve,sep} from 'node:path'
import {parseJsonStream} from './json-stream.ts'
import {ChunkStoreError,type ArchiveChunkStore,type ChunkScope} from './chunk-store.ts'
import type {RecordInput} from './catalog-types.ts'
import {clean} from './store.ts'

const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex')
const maxFile=8*1024*1024,maxTotal=64*1024*1024,maxSessions=256,maxUpdates=10000
type File={relative:string;size:number;sha256:string;identity:string}
type Session={bucket:string;name:string;summary:File;updates:File|null;chat:File|null}
export type GrokBuildInventory={root:string;sessions:readonly Session[];fingerprint:string}
export const grokBuildAdapterVersion='grok-build-2bdd1d6-physical-updates-1'
const scanChild=String.raw`
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const root=process.argv[1];if(process.cwd()!==root)process.exit(76)
let total=0,visited=0;const sessions=[]
const identity=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
function file(name,relative){
 let fd;try{fd=fs.openSync(name,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  const before=fs.fstatSync(fd);if(!before.isFile()||before.size>8388608)throw Error('file')
  total+=before.size;if(total>67108864)throw Error('total')
  const h=crypto.createHash('sha256'),buffer=Buffer.alloc(65536);let at=0
  while(at<before.size){const n=fs.readSync(fd,buffer,0,Math.min(buffer.length,before.size-at),at);if(!n)throw Error('short');h.update(buffer.subarray(0,n));at+=n}
  if(fs.readSync(fd,buffer,0,1,at))throw Error('growth')
  if(identity(before)!==identity(fs.fstatSync(fd))||identity(before)!==identity(fs.lstatSync(name)))throw Error('changed')
  return {relative,size:before.size,sha256:h.digest('hex'),identity:identity(before)}
 }finally{if(fd!==undefined)fs.closeSync(fd)}
}
function enter(name,expected){
 const s=fs.lstatSync(name);if(!s.isDirectory()||s.isSymbolicLink())throw Error('directory')
 process.chdir(name);if(process.cwd()!==expected)throw Error('escape')
}
function leave(expected){process.chdir('..');if(process.cwd()!==expected)throw Error('moved')}
try{
 enter('sessions',path.join(root,'sessions'))
 for(const bucket of fs.readdirSync('.',{withFileTypes:true})){
  if(++visited>4096||bucket.isSymbolicLink())throw Error('bucket')
  if(!bucket.isDirectory())continue
  const bp=path.join(root,'sessions',bucket.name);enter(bucket.name,bp)
  for(const session of fs.readdirSync('.',{withFileTypes:true})){
   if(++visited>8192||session.isSymbolicLink())throw Error('session')
   if(!session.isDirectory())continue
   if(sessions.length>=256)throw Error('count')
   const sp=path.join(bp,session.name);enter(session.name,sp)
   const names=fs.readdirSync('.');if(!names.includes('summary.json')){leave(bp);continue}
   const base='sessions/'+bucket.name+'/'+session.name+'/'
   const summary=file('summary.json',base+'summary.json')
   const updates=names.includes('updates.jsonl')?file('updates.jsonl',base+'updates.jsonl'):null
   const chat=names.includes('chat_history.jsonl')?file('chat_history.jsonl',base+'chat_history.jsonl'):null
   sessions.push({bucket:bucket.name,name:session.name,summary,updates,chat});leave(bp)
  }
  leave(path.join(root,'sessions'))
 }
 leave(root);sessions.sort((a,b)=>(a.bucket+'/'+a.name).localeCompare(b.bucket+'/'+b.name))
 process.stdout.write(JSON.stringify(sessions))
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
 for(const part of path.slice(current.length).split(sep).filter(Boolean)){current=join(current,part);const s=lstatSync(current);if(!s.isDirectory()||s.isSymbolicLink())throw new Error('unsafe Grok Build root')}
 const canonical=realpathSync(path);if(canonical!==path)throw new Error('unsafe Grok Build root');return canonical}
const safe=(value:string)=>value.length>0&&value!=='.'&&value!=='..'&&!value.includes('/')&&!value.includes('\\')&&!value.includes('\0')&&Buffer.from(value).toString('utf8')===value
function bytes(root:string,file:File){const parts=file.relative.split('/');if(parts.some(part=>!safe(part)))throw new Error('unsafe Grok Build path')
 const directory=join(root,...parts.slice(0,-1)),name=parts.at(-1)!
 const result=spawnSync(process.execPath,['-e',readChild,directory,name],{cwd:directory,env:{},timeout:15000,maxBuffer:maxFile+4096})
 if(result.error||result.status!==0)throw new Error('Grok Build source changed')
 const lf=result.stdout.indexOf(10);if(lf<0||lf>4096)throw new Error('Grok Build reader frame')
 const header=JSON.parse(result.stdout.subarray(0,lf).toString()) as {identity:string;size:number}
 const data=result.stdout.subarray(lf+1)
 if(header.size!==data.length||header.identity!==file.identity||file.size!==data.length||file.sha256!==hash(data))throw new Error('Grok Build source changed')
 return data
}
const decode=(value:Buffer)=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(value)
export function grokBuildInventory(configuredRoot:string):GrokBuildInventory{
 const root=rootPath(configuredRoot),result=spawnSync(process.execPath,['-e',scanChild,root],{cwd:root,env:{},timeout:60000,maxBuffer:2*1024*1024})
 if(result.error||result.status!==0)throw new Error('unsafe Grok Build inventory')
 const sessions=JSON.parse(result.stdout.toString()) as Session[]
 if(!Array.isArray(sessions)||sessions.length>maxSessions||sessions.reduce((sum,s)=>sum+s.summary.size+(s.updates?.size??0)+(s.chat?.size??0),0)>maxTotal||sessions.some(s=>!safe(s.bucket)||!safe(s.name)))throw new Error('invalid Grok Build inventory')
 return {root,sessions,fingerprint:hash(JSON.stringify([root,sessions.map(s=>[s.bucket,s.name,s.summary.sha256,s.updates?.sha256??null,s.chat?.sha256??null])]))}
}
const object=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('invalid Grok Build record');return v as Record<string,unknown>}
const string=(v:unknown,max=4096):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&!v.includes('\0')&&Buffer.from(v).toString('utf8')===v
async function* rawBytes(value:unknown){const data=Buffer.from(JSON.stringify(value));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id}
async function* textChunks(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
function lines(value:Buffer){const rows:Buffer[]=[];let start=0
 for(let i=0;i<value.length;i++)if(value[i]===10){const end=i>start&&value[i-1]===13?i-1:i;rows.push(value.subarray(start,end));start=i+1}
 if(start<value.length)rows.push(value.subarray(start));return rows}
export async function* grokBuildRecords(root:string,inventory:GrokBuildInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 if(rootPath(root)!==inventory.root)throw new Error('Grok Build source changed')
 for(let i=start;i<end;i++){
  signal?.throwIfAborted();const entry=inventory.sessions[i]!,key=`${entry.bucket}/${entry.name}`
  let summary:Record<string,unknown>,rows:Buffer[],sidecar:Buffer[]|null
  try{summary=object(JSON.parse(decode(bytes(inventory.root,entry.summary))));const info=object(summary.info)
   if(!string(info.id)||info.id!==entry.name)throw new Error('invalid Grok Build identity')
   rows=entry.updates?lines(bytes(inventory.root,entry.updates)):[]
   sidecar=entry.chat?lines(bytes(inventory.root,entry.chat)):null
   if(rows.length>maxUpdates)throw new Error('Grok Build update limit')
  }catch(error){if(error instanceof Error&&/source changed|unsafe Grok Build|reader frame/.test(error.message))throw error
   yield {type:'failure',code:'invalid_grok_build_session',record:key};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.sessions.length};continue}
  type Event={id:string;role:string;content:string;timestamp:string|null;raw:unknown}
  const events:Event[]=[],failures:number[]=[],cache:unknown[]=[];let media=false,invalidCache=0
  for(const line of sidecar??[]){try{cache.push(object(JSON.parse(decode(line))))}catch{invalidCache++}}
  for(const [index,line] of rows.entries()){
   try{const row=object(JSON.parse(decode(line))),legacy=row.method===undefined&&row.params===undefined
    const params=legacy?row:row.params&&typeof row.params==='object'&&!Array.isArray(row.params)?object(row.params):null
    const update=params?.update&&typeof params.update==='object'&&!Array.isArray(params.update)?object(params.update):null
    const validNotification=params?.sessionId===entry.name&&string(update?.sessionUpdate,256)
    if(!validNotification)failures.push(index+1)
    const content=update?.content&&typeof update.content==='object'&&!Array.isArray(update.content)?object(update.content):null
    const text=validNotification&&content?.type==='text'&&typeof content.text==='string'?content.text:''
    if(content&&content.type!=='text')media=true
    if(Buffer.byteLength(text)>1048576)throw new Error('text limit')
    const seconds=row.timestamp,stamp=typeof seconds==='number'&&Number.isSafeInteger(seconds)&&seconds>=0&&seconds<=8640000000000?new Date(seconds*1000).toISOString():null
    const tag=validNotification?update!.sessionUpdate as string:'unrecognized',role=tag==='user_message_chunk'?'user':tag==='agent_message_chunk'?'assistant':tag
    events.push({id:`line:${index+1}`,role,content:text,timestamp:stamp,raw:row})
   }catch{failures.push(index+1)}
  }
  let convRaw:string,sealed:{content:string;raw:string}[]
  try{convRaw=await raw(chunks,scope,clean({format:'grok-build',source:key,summary,chatHistoryCache:cache}),signal);sealed=[]
   for(const event of events){signal?.throwIfAborted();sealed.push({content:(await chunks.putText(scope,textChunks(event.content),{signal})).id,raw:await raw(chunks,scope,clean(event.raw),signal)})}
  }catch(error){if(!(error instanceof ChunkStoreError)||!['invalid_json','invalid_input','budget_exceeded'].includes(error.code))throw error
   yield {type:'failure',code:'invalid_grok_build_raw',record:key};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.sessions.length};continue}
  const title=string(summary.generated_title,4096)&&summary.generated_title.trim()?summary.generated_title.trim():string(summary.session_summary,4096)&&summary.session_summary.trim()?summary.session_summary.trim():key
  yield {type:'conversation',id:key,title,raw:convRaw}
  for(const [j,event] of events.entries())yield {type:'message',conversation:key,id:event.id,role:event.role,timestamp:event.timestamp,content:sealed[j]!.content,raw:sealed[j]!.raw}
  for(const line of failures)yield {type:'failure',code:'invalid_grok_build_update',record:`${key}:line:${line}`}
  if(invalidCache)yield {type:'failure',code:'invalid_grok_build_chat_cache',record:key}
  if(!entry.updates)yield {type:'missing',capability:'history',code:'grok_build_updates_absent'}
  if(media)yield {type:'missing',capability:'attachments',code:'grok_build_media_not_copied'}
  yield {type:'conversation-end',id:key,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.sessions.length}
 }
 if(!inventory.sessions.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
