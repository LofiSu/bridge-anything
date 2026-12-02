import {createHash} from 'node:crypto'
import {lstatSync,realpathSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {join,parse,resolve,sep} from 'node:path'
import {parseJsonStream} from './json-stream.ts'
import {clean} from './store.ts'
import type {ArchiveChunkStore,ChunkScope} from './chunk-store.ts'
import type {RecordInput} from './catalog-types.ts'

const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex')
const maxIndex=8*1024*1024,maxJournal=8*1024*1024,maxTotal=64*1024*1024,maxSessions=256,maxMessages=10000
const object=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('invalid Grok App object');return v as Record<string,unknown>}
const id=(v:unknown)=>{if(typeof v!=='string'||!v||Buffer.byteLength(v)>256||v==='.'||v==='..'||v.includes('/')||v.includes('\\')||v.includes('\0'))throw new Error('invalid Grok App ID');return v}
function rootPath(root:string){
 const path=resolve(root);let current=parse(path).root
 for(const part of path.slice(current.length).split(sep).filter(Boolean)){current=join(current,part);const stat=lstatSync(current);if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('unsafe Grok App root')}
 return realpathSync(path)
}
type File={relative:string;size:number;sha256:string;identity:string}
// A child process anchors cwd to the selected directory before opening the
// basename. This avoids a path-ancestor swap between a parent lstat and open.
const readChild=String.raw`
const fs=require('node:fs')
if(process.cwd()!==process.argv[1])process.exit(76)
const name=process.argv[2],max=Number(process.argv[3])
let fd
try{
 fd=fs.openSync(name,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
 const before=fs.fstatSync(fd)
 if(!before.isFile())process.exit(81)
 if(before.size>max)process.exit(79)
 const data=Buffer.alloc(before.size)
 let offset=0
 while(offset<data.length){const n=fs.readSync(fd,data,offset,data.length-offset,offset);if(!n)process.exit(80);offset+=n}
 if(fs.readSync(fd,Buffer.alloc(1),0,1,offset))process.exit(80)
 const after=fs.fstatSync(fd),named=fs.lstatSync(name)
 const identity=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
 if(identity(before)!==identity(after)||identity(before)!==identity(named))process.exit(80)
 process.stdout.write(JSON.stringify({identity:identity(before),size:data.length})+'\n')
 process.stdout.write(data)
}catch(error){process.exit(error&&error.code==='ENOENT'?78:77)}
finally{if(fd!==undefined)fs.closeSync(fd)}
`
function bytes(root:string,relative:string,max:number,expected?:File):{file:File;data:Buffer}{
 const parts=relative.split('/')
 if(parts.some(part=>!part||part==='.'||part==='..'||part.includes('\\')||part.includes('\0')))throw new Error('unsafe Grok App path')
 const directory=join(root,...parts.slice(0,-1)),name=parts.at(-1)!
 const run=spawnSync(process.execPath,['-e',readChild,directory,name,String(max)],{cwd:directory,env:{},timeout:15000,maxBuffer:max+4096})
 if(run.error){if((run.error as NodeJS.ErrnoException).code==='ENOENT')throw Object.assign(new Error('Grok App journal missing'),{code:'ENOENT'});throw new Error('unsafe Grok App read')}
 if(run.status===78)throw Object.assign(new Error('Grok App journal missing'),{code:'ENOENT'})
 if(run.status!==0)throw new Error(run.status===79?'Grok App file limit':'unsafe Grok App read')
 const newline=run.stdout.indexOf(10)
 if(newline<0||newline>4096)throw new Error('Grok App source changed')
 const header=JSON.parse(run.stdout.subarray(0,newline).toString('utf8')) as {identity:string;size:number}
 const data=run.stdout.subarray(newline+1),file={relative,size:data.length,sha256:hash(data),identity:header.identity}
 if(header.size!==data.length||expected&&(expected.size!==file.size||expected.sha256!==file.sha256||expected.identity!==file.identity))throw new Error('Grok App source changed')
 return {file,data}
}
function json(data:Buffer):unknown{return JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data))}
export type GrokAppEntry={id:string;meta:Record<string,unknown>;journal:File|null}
export type GrokAppInventory={root:string;index:File;entries:readonly GrokAppEntry[];fingerprint:string}
export function grokAppInventory(configuredRoot:string):GrokAppInventory{
 const root=rootPath(configuredRoot),index=bytes(root,'sessions_index.json',maxIndex),rows=json(index.data)
 if(!Array.isArray(rows)||rows.length>maxSessions)throw new Error('invalid Grok App index')
 const seen=new Set<string>(),entries:GrokAppEntry[]=[];let total=index.data.length
 for(const row of rows){const meta=object(row),key=id(meta.id);if(seen.has(key))throw new Error('duplicate Grok App session');seen.add(key)
  if(typeof meta.title!=='string'||Buffer.byteLength(meta.title)>4096||typeof meta.createdAt!=='string'||typeof meta.updatedAt!=='string')throw new Error('invalid Grok App metadata')
  let journal:File|null
  try{journal=bytes(root,`sessions/${key}/messages.json`,maxJournal).file}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;journal=null}
  total+=journal?.size??0;if(total>maxTotal)throw new Error('Grok App inventory limit')
  const safeMeta={...meta}
  if('systemPromptOverride' in safeMeta)safeMeta.systemPromptOverride='[REDACTED]'
  entries.push({id:key,meta:clean(safeMeta) as Record<string,unknown>,journal})
 }
 entries.sort((a,b)=>a.id.localeCompare(b.id))
 return {root,index:index.file,entries,fingerprint:hash(JSON.stringify([root,index.file.sha256,entries.map(e=>[e.id,e.journal?.sha256??null])]))}
}
async function* rawBytes(value:unknown){const data=Buffer.from(JSON.stringify(value));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(store:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await store.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id}
async function* textChunks(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
export const grokAppAdapterVersion='grok-app-v0.2.51-local-json-1'
export async function* grokAppRecords(root:string,inventory:GrokAppInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 if(rootPath(root)!==inventory.root)throw new Error('Grok App source changed')
 for(let i=start;i<end;i++){
  signal?.throwIfAborted();const entry=inventory.entries[i]!
  if(!entry.journal){yield {type:'failure',code:'missing_grok_app_journal',record:entry.id};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.entries.length};continue}
  let rows:Record<string,unknown>[]
  try{const value=json(bytes(inventory.root,entry.journal.relative,maxJournal,entry.journal).data);if(!Array.isArray(value)||value.length>maxMessages)throw new Error('invalid Grok App journal');rows=value.map(object)
   const ids=new Set<string>();for(const row of rows){const key=id(row.id);if(ids.has(key)||typeof row.role!=='string'||!row.role||row.role.length>256||typeof row.content!=='string'||typeof row.createdAt!=='string'||Number.isNaN(Date.parse(row.createdAt))||Buffer.byteLength(row.content)>1024*1024)throw new Error('invalid Grok App message');ids.add(key)}
  }catch(error){if(error instanceof Error&&/source changed|unsafe Grok App|Grok App file limit/.test(error.message))throw error
   yield {type:'failure',code:'invalid_grok_app_journal',record:entry.id};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.entries.length};continue}
  const convRaw=await raw(chunks,scope,{format:'grok-app',index:entry.meta,journal:clean(rows)},signal)
  const sealed=[];for(const row of rows){signal?.throwIfAborted();sealed.push({content:(await chunks.putText(scope,textChunks(row.content as string),{signal})).id,raw:await raw(chunks,scope,clean(row),signal)})}
  yield {type:'conversation',id:entry.id,title:entry.meta.title as string,raw:convRaw}
  for(const [j,row] of rows.entries()){if(Array.isArray(row.attachments)&&row.attachments.length)yield {type:'missing',capability:'attachments',code:'grok_app_attachment_paths_not_authorized'}
   yield {type:'message',conversation:entry.id,id:row.id as string,role:row.role as string,timestamp:new Date(row.createdAt as string).toISOString(),content:sealed[j]!.content,raw:sealed[j]!.raw}}
  yield {type:'conversation-end',id:entry.id,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.entries.length}
 }
 if(!inventory.entries.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
