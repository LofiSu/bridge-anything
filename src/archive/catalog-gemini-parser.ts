import { createHash } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, mkdtempSync, openSync, readSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { createReadStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseJsonStream, serializeJsonTokens, type JsonToken } from './json-stream.ts'

const maxFiles=256, maxFileBytes=128*1024*1024, maxInventoryBytes=1024*1024*1024
const maxRecordBytes=4*1024*1024, maxEvents=200000
const hash=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex')
export class GeminiSourceError extends Error { constructor(message:string){super(message);this.name='GeminiSourceError'} }
const invalid=(what:string):never=>{throw new GeminiSourceError(what)}
const obj=(x:unknown):Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:invalid('invalid object')
const id=(x:unknown):string=>typeof x==='string'&&x.length>0&&x.length<=4096&&!x.includes('\0')?x:invalid('invalid identifier')
export type GeminiFile={path:string;relative:string;size:number;digest:string;format:'json'|'jsonl';parent?:string}
export type GeminiInventory={files:readonly GeminiFile[];fingerprint:string}
function root(root:string){
 const configured=resolve(root)
 let at=configured
 for(;;){const stat=lstatSync(at);if(stat.isSymbolicLink())invalid('source link');if(at===resolve(at,'..'))break;at=resolve(at,'..')}
 const base=realpathSync(configured)
 if(!lstatSync(base).isDirectory())invalid('source root')
 return base
}
function checked(file:GeminiFile,rootPath:string):string{
 rootPath=root(rootPath)
 const name=relative(rootPath,resolve(file.path))
 if(!name||name==='..'||name.startsWith(`..${sep}`)||isAbsolute(name))invalid('source path')
 let at=rootPath
 for(const part of name.split(sep)){at=join(at,part);if(lstatSync(at).isSymbolicLink())invalid('source link')}
 if(!lstatSync(at).isFile())invalid('source file')
 return at
}
function fileHash(path:string, expected?:GeminiFile):string{
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW)
 try{
  const before=fstatSync(fd)
  if(!before.isFile()||before.size>maxFileBytes||(expected&&before.size!==expected.size))invalid('source size')
  const digest=createHash('sha256'),buffer=Buffer.allocUnsafe(65536)
  let position=0,count=0
  while((count=readSync(fd,buffer,0,buffer.length,position))>0){digest.update(buffer.subarray(0,count));position+=count}
  const after=fstatSync(fd),named=lstatSync(path)
  if(position!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.dev!==before.dev||after.ino!==before.ino||named.dev!==before.dev||named.ino!==before.ino)invalid('source changed')
  const result=digest.digest('hex');if(expected&&result!==expected.digest)invalid('source changed')
  return result
 }finally{closeSync(fd)}
}
export function verifyGeminiFile(file:GeminiFile,configuredRoot:string){fileHash(checked(file,root(configuredRoot)),file)}
export function geminiInventory(configuredRoot:string):GeminiInventory{
 const base=root(configuredRoot),files:GeminiFile[]=[]
 let bytes=0,visited=0
 const walk=(dir:string,depth:number)=>{
  if(depth>3)invalid('source depth')
  for(const entry of readdirSync(dir,{withFileTypes:true})){
   if(++visited>1024)invalid('source inventory')
   const path=join(dir,entry.name)
   if(entry.isSymbolicLink())invalid('source link')
   if(entry.isDirectory()){walk(path,depth+1);continue}
   if(!entry.isFile())continue
   const rel=relative(base,path),parts=rel.split(sep)
   const main=parts.length===1&&/^session-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-(?:\d+-)?[A-Za-z0-9_-]{8}\.jsonl?$/.test(entry.name)
   const child=parts.length===2&&/^[A-Za-z0-9_-]{8,128}$/.test(parts[0]!)&&/^[A-Za-z0-9_-]{8,128}\.jsonl?$/.test(entry.name)
   if(!main&&!child)continue
   const stat=lstatSync(path)
   if(stat.size>maxFileBytes||files.length>=maxFiles||bytes+stat.size>maxInventoryBytes)invalid('source inventory')
   bytes+=stat.size
   const format=entry.name.endsWith('.jsonl')?'jsonl':'json'
   files.push({path,relative:rel,size:stat.size,digest:fileHash(path),format,parent:parts.length>1?parts.at(-2):undefined})
  }
 }
 walk(base,0)
 // JSONL is the newer native representation when migration leaves both formats.
 files.sort((a,b)=>a.format===b.format?(a.relative<b.relative?-1:a.relative>b.relative?1:0):(a.format==='jsonl'?-1:1))
 return {files,fingerprint:hash(JSON.stringify(files.map(x=>[x.relative,x.size,x.digest,x.format])))}
}
async function* bytes(path:string):AsyncGenerator<Uint8Array>{for await(const chunk of createReadStream(path,{highWaterMark:65536}))yield chunk as Buffer}
export function rawSource(file:GeminiFile):AsyncIterable<JsonToken>{
 if(file.format==='json')return parseJsonStream(bytes(file.path))
 return parseJsonStream((async function*(){
  yield Buffer.from('[');let first=true
  for await(const line of lines(file.path)){
   if(!line.trim())continue
   try{JSON.parse(line)}catch{continue}
   const data=Buffer.from((first?'':',')+line);first=false
   for(let offset=0;offset<data.length;offset+=65536)yield data.subarray(offset,offset+65536)
  }
  yield Buffer.from(']')
 })())
}
async function* lines(path:string):AsyncGenerator<string>{
 const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});let text=''
 try{
  for await(const chunk of bytes(path)){
   text+=decoder.decode(chunk,{stream:true})
   if(Buffer.byteLength(text)>maxRecordBytes+65536)invalid('event too large')
   let at:number
   while((at=text.indexOf('\n'))>=0){const line=text.slice(0,at).replace(/\r$/,'');text=text.slice(at+1);if(Buffer.byteLength(line)>maxRecordBytes)invalid('event too large');yield line}
  }
  text+=decoder.decode()
  if(text.length)yield text
 }catch(error){if(error instanceof GeminiSourceError||!(error instanceof TypeError))throw error;invalid('invalid UTF-8')}
}
async function fromTokens(tokens:JsonToken[]):Promise<string>{
 const chunks:Buffer[]=[];let size=0
 for await(const chunk of serializeJsonTokens((async function*(){yield* tokens})())){size+=chunk.length;if(size>maxRecordBytes)invalid('record too large');chunks.push(Buffer.from(chunk))}
 return Buffer.concat(chunks,size).toString('utf8')
}
function safeNumber(token:JsonToken){
 if(token.kind!=='number')return
 const value=Number(token.lexeme)
 if(!Number.isFinite(value)||(Number.isInteger(value)&&!Number.isSafeInteger(value))||(value===0&&/[1-9]/.test(token.lexeme.replace(/[eE].*/,''))))invalid('unsupported numeric token')
}
async function parseEvent(line:string):Promise<unknown>{
 const input=(async function*(){const data=Buffer.from(line);for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)})()
 for await(const token of parseJsonStream(input))safeNumber(token)
 return JSON.parse(line)
}
async function* legacyMessages(file:GeminiFile,metadata:Record<string,string>,signal?:AbortSignal):AsyncGenerator<Record<string,unknown>>{
 let depth=0,inMessages=false,capture:JsonToken[]|null=null,captureDepth=0,topKey='',metadataText:string|null=null,metadataKey=''
 try { for await(const token of parseJsonStream(bytes(file.path),{signal})){
  signal?.throwIfAborted()
  safeNumber(token)
  if(token.kind==='key'&&depth===1)topKey=token.value
  if(depth===1&&token.kind==='array-start'&&topKey==='messages')inMessages=true
  if(depth===1&&token.kind==='string-start'&&['sessionId','projectHash','startTime','lastUpdated','summary'].includes(topKey)){metadataText='';metadataKey=topKey}
  else if(metadataText!==null&&token.kind==='string-chunk')metadataText+=token.value
  else if(metadataText!==null&&token.kind==='string-end'){if(metadataText.length>4096)invalid('metadata too large');metadata[metadataKey]=metadataText;metadataText=null}
  if(inMessages&&depth===2&&token.kind==='object-start'&&!capture){capture=[];captureDepth=0}
  if(capture){
   capture.push(token)
   if(token.kind==='object-start'||token.kind==='array-start')captureDepth++
   if(token.kind==='object-end'||token.kind==='array-end')captureDepth--
   if(capture.length>300000)invalid('record too complex')
   if(captureDepth===0){
    const value=obj(JSON.parse(await fromTokens(capture)));capture=null;yield value
   }
  }
  if(inMessages&&depth===2&&token.kind==='array-end')inMessages=false
  if(token.kind==='object-start'||token.kind==='array-start')depth++
  if(token.kind==='object-end'||token.kind==='array-end')depth--
 }} catch(error){
  if(error instanceof GeminiSourceError)throw error
  if(error instanceof SyntaxError || (error instanceof Error && /invalid JSON stream|limit exceeded|encoded data was not valid/.test(error.message)))invalid('invalid legacy JSON')
  throw error
 }
 if(!metadata.sessionId||!metadata.projectHash)invalid('missing metadata')
}
export class GeminiReplay {
 readonly folder:string
 readonly db:DatabaseSync
 readonly metadata:Record<string,string>={}
 issues:string[]=[]
 private count=0
 private next=0
 constructor(){
  this.folder=mkdtempSync(join(tmpdir(),'bridge-gemini-'))
  this.db=new DatabaseSync(join(this.folder,'replay.sqlite'))
  this.db.exec('PRAGMA journal_mode=DELETE; PRAGMA cache_size=-1024; CREATE TABLE messages(id TEXT PRIMARY KEY,ord INTEGER NOT NULL,body TEXT NOT NULL); CREATE INDEX order_index ON messages(ord,id)')
 }
 close(){this.db.close();rmSync(this.folder,{recursive:true,force:true})}
 private upsert(value:unknown){
  const record=obj(value),key=id(record.id),body=JSON.stringify(record)
  if(Buffer.byteLength(body)>maxRecordBytes)invalid('record too large')
  const old=this.db.prepare('SELECT ord FROM messages WHERE id=?').get(key) as {ord:number}|undefined
  const ord=old?.ord??this.next++
  this.db.prepare('INSERT INTO messages VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(key,ord,body)
  if(++this.count>maxEvents)invalid('too many events')
 }
 private patch(value:unknown){
  const patch=obj(value)
  const apply=(update:unknown)=>{
   const u=obj(update);if(typeof u.id!=='string')return
   const row=this.db.prepare('SELECT body FROM messages WHERE id=?').get(u.id) as {body:string}|undefined
   if(!row)return
   const old=obj(JSON.parse(row.body));const next={...old}
   if('content' in u&&u.content!==undefined)next.content=u.content
   if(Array.isArray(u.toolCalls)&&next.type==='gemini'&&Array.isArray(next.toolCalls)){
    const changes=u.toolCalls
    next.toolCalls=next.toolCalls.map((call:unknown)=>{
     const current=obj(call),change=changes.find((item:unknown)=>{try{return obj(item).id===current.id}catch{return false}})
     return change&&typeof change==='object'&&'result' in obj(change)?{...current,result:obj(change).result}:current
    })
   }
   const body=JSON.stringify(next);if(Buffer.byteLength(body)>maxRecordBytes)invalid('record too large')
   this.db.prepare('UPDATE messages SET body=? WHERE id=?').run(body,u.id)
  }
  if(typeof patch.id==='string')apply(patch)
  if(Array.isArray(patch.updates))for(const u of patch.updates)apply(u)
  if(Array.isArray(patch.removeIds))for(const key of patch.removeIds)if(typeof key==='string')this.db.prepare('DELETE FROM messages WHERE id=?').run(key)
  if(Array.isArray(patch.orderIds)){
   const selected=new Set(patch.orderIds.filter((key):key is string=>typeof key==='string'))
   const rows=[...this.db.prepare('SELECT id FROM messages ORDER BY ord,id').iterate()] as {id:string}[]
   const existing=new Set(rows.map(row=>row.id)),added=new Set<string>()
   const ordered=[...rows.filter(row=>!selected.has(row.id)),...patch.orderIds.filter((key):key is string=>typeof key==='string').filter(key=>{if(!existing.has(key)||added.has(key))return false;added.add(key);return true}).map(id=>({id}))]
   for(const [index,row] of ordered.entries())this.db.prepare('UPDATE messages SET ord=? WHERE id=?').run(index,row.id)
   this.next=ordered.length
  }
 }
 apply(value:unknown){
  const event=obj(value)
  if(typeof event.$rewindTo==='string'){
   const row=this.db.prepare('SELECT ord FROM messages WHERE id=?').get(event.$rewindTo) as {ord:number}|undefined
   if(row)this.db.prepare('DELETE FROM messages WHERE ord>=?').run(row.ord)
   else this.db.exec('DELETE FROM messages')
  }else if(event.$patch!==undefined)this.patch(event.$patch)
  else if(event.$set!==undefined){
   const set=obj(event.$set)
   for(const [key,val] of Object.entries(set))if(key!=='messages'&&typeof val==='string'&&val.length<=4096)this.metadata[key]=val
   if(Array.isArray(set.messages)){
    this.db.exec('DELETE FROM messages');this.next=0
    for(const message of set.messages)this.upsert(message)
   }
  }else if(typeof event.id==='string')this.upsert(event)
  else if(Object.entries(event).every(([key,val])=>!key.startsWith('$')&&typeof val==='string')){
   for(const [key,val] of Object.entries(event))if(typeof val==='string'&&val.length<=4096)this.metadata[key]=val
  }else invalid('unsupported Gemini event')
 }
 async load(file:GeminiFile,base:string,signal?:AbortSignal){
  checked(file,base)
  if(file.format==='json'){
   for await(const record of legacyMessages(file,this.metadata,signal))this.upsert(record)
  }else{
   for await(const line of lines(file.path)){
    signal?.throwIfAborted();if(!line.trim())continue
    try{this.apply(await parseEvent(line))}catch(error){if(error instanceof SyntaxError)this.issues.push('invalid_gemini_event');else throw error}
   }
  }
  fileHash(file.path,file)
  id(this.metadata.sessionId);id(this.metadata.projectHash)
 }
 *messages():Generator<Record<string,unknown>>{
  const statement=this.db.prepare('SELECT body FROM messages ORDER BY ord,id')
  for(const row of statement.iterate() as Iterable<{body:string}>)yield obj(JSON.parse(row.body))
 }
 get size(){return Number((this.db.prepare('SELECT count(*) AS n FROM messages').get() as {n:number}).n)}
}
