import {createHash} from 'node:crypto'
import {constants,closeSync,fstatSync,lstatSync,openSync,opendirSync,readSync,type Stats,type Dirent} from 'node:fs'
import {join,parse,resolve,sep} from 'node:path'
import type {ArchiveChunkStore,ChunkScope} from './chunk-store.ts'
import type {RecordInput} from './catalog-types.ts'
import {parseJsonStream} from './json-stream.ts'
import {clean} from './store.ts'

const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex')
const maxFile=8*1024*1024,maxFiles=4096,maxLines=100000,maxEntries=8192
type Entry={relative:string;size:number;identity:string;conflict?:{relative:string;identity:string}}
export type CursorTranscriptInventory={root:string;files:readonly Entry[];fingerprint:string}
export const cursorTranscriptAdapterVersion='cursor-editor-jsonl-magpie-865726e-1'

const identity=(stat:Stats)=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':')
function directory(path:string){const stat=lstatSync(path)
 if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o022)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw new Error('unsafe Cursor transcript directory')
 return identity(stat)
}
function list(path:string,budget:{remaining:number},signal?:AbortSignal):Dirent[]{const dir=opendirSync(path),items:Dirent[]=[]
 try{for(;;){signal?.throwIfAborted();const item=dir.readSync();if(!item)break;if(--budget.remaining<0)throw new Error('Cursor transcript entry limit');items.push(item)}}finally{dir.closeSync()}
 return items
}
function rootPath(configured:string){const root=resolve(configured);let current=parse(root).root
 for(const part of root.slice(current.length).split(sep).filter(Boolean)){const stat=lstatSync(current)
  if((stat.mode&0o022)!==0&&!(stat.uid===0&&(stat.mode&0o1000)!==0))throw new Error('unsafe Cursor transcript ancestor')
  current=join(current,part);const child=lstatSync(current)
  if(!child.isDirectory()||child.isSymbolicLink())throw new Error('unsafe Cursor transcript ancestor')
 }
 directory(root)
 return root
}
function read(root:string,relative:string,expected?:string):Buffer{
 const parts=relative.split('/')
 if(parts.some(part=>!part||part==='.'||part==='..'||!/^[A-Za-z0-9_.-]+$/.test(part)))throw new Error('invalid Cursor transcript path')
 let parent=root
 const ancestors=[{path:root,identity:directory(root)}]
 for(const part of parts.slice(0,-1)){parent=join(parent,part);ancestors.push({path:parent,identity:directory(parent)})}
 const path=join(parent,parts.at(-1)!),before=lstatSync(path)
 if(!before.isFile()||before.isSymbolicLink()||before.size>maxFile)throw new Error('unsafe Cursor transcript file')
 if(expected!==undefined&&identity(before)!==expected)throw new Error('Cursor transcript source changed')
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{const opened=fstatSync(fd)
  if(opened.dev!==before.dev||opened.ino!==before.ino||opened.size!==before.size)throw new Error('Cursor transcript changed')
  const data=Buffer.alloc(opened.size)
  for(let offset=0;offset<data.length;){const n=readSync(fd,data,offset,data.length-offset,offset);if(!n)throw new Error('Cursor transcript changed');offset+=n}
  const after=fstatSync(fd),named=lstatSync(path)
  if(identity(after)!==identity(opened)||identity(named)!==identity(opened)||ancestors.some(item=>directory(item.path)!==item.identity))throw new Error('Cursor transcript changed')
  return data
 }finally{closeSync(fd)}
}
export function cursorTranscriptInventory(configured:string,signal?:AbortSignal):CursorTranscriptInventory{
 const root=rootPath(configured),files:Entry[]=[],seen=new Set<string>(),budget={remaining:maxEntries}
 for(const project of list(root,budget,signal)){
  signal?.throwIfAborted()
  if(project.isSymbolicLink())throw new Error('unsafe Cursor project')
  if(!project.isDirectory())continue
  if(!/^[A-Za-z0-9_.-]{1,256}$/.test(project.name))throw new Error('invalid Cursor project')
  const transcriptDir=join(root,project.name,'agent-transcripts')
  try{directory(transcriptDir)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error}
  const add=(relative:string)=>{if(seen.has(relative)||files.length>=maxFiles)throw new Error('Cursor transcript file limit');seen.add(relative)
   const stat=lstatSync(join(root,...relative.split('/')))
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size>maxFile)throw new Error('unsafe Cursor transcript file')
   files.push({relative,size:stat.size,identity:identity(stat)})}
  for(const item of list(transcriptDir,budget,signal)){
   signal?.throwIfAborted()
   if(item.isSymbolicLink())throw new Error('unsafe Cursor transcript entry')
   if(item.isFile()&&/^[A-Za-z0-9_-]{1,256}\.jsonl$/.test(item.name))add(`${project.name}/agent-transcripts/${item.name}`)
   if(item.isDirectory()&&/^[A-Za-z0-9_-]{1,256}$/.test(item.name)){
    const child=join(transcriptDir,item.name);directory(child)
    const primary=`${item.name}.jsonl`
    for(const file of list(child,budget,signal)){
     if(file.isSymbolicLink())throw new Error('unsafe Cursor transcript entry')
     if(file.isFile()&&file.name===primary)add(`${project.name}/agent-transcripts/${item.name}/${primary}`)
    }
   }
  }
 }
 files.sort((a,b)=>a.relative.localeCompare(b.relative))
 const unique:Entry[]=[],positions=new Map<string,number>()
 for(const file of files){signal?.throwIfAborted();const parts=file.relative.split('/'),id=parts.at(-1)!,key=`${parts[0]}/${id}`
  const earlier=positions.get(key)
  if(earlier!==undefined){const previous=unique[earlier]!,equal=hash(read(root,previous.relative,previous.identity))===hash(read(root,file.relative,file.identity));const chosen=parts.length>3?file:previous,other=parts.length>3?previous:file;unique[earlier]={...chosen,...(!equal?{conflict:{relative:other.relative,identity:other.identity}}:{})};continue}
  positions.set(key,unique.length);unique.push(file)
 }
 return {root,files:unique,fingerprint:hash(JSON.stringify([root,unique]))}
}
type Row=Record<string,unknown>
const object=(value:unknown):Row=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('invalid Cursor transcript row');return value as Row}
function depth(value:unknown){const pending=[{value,depth:0}];let visited=0
 while(pending.length){const item=pending.pop()!;if(++visited>200000||item.depth>64)throw new Error('invalid Cursor transcript depth')
  if(item.value&&typeof item.value==='object')for(const child of Object.values(item.value))pending.push({value:child,depth:item.depth+1})
 }
}
function scrub(value:unknown):unknown{
 if(Array.isArray(value))return value.map(scrub)
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>{
  if(['arguments','input','args','output','result','toolResult'].includes(key)&&typeof item==='string'){
   try{const parsed=JSON.parse(item) as unknown;depth(parsed);return [key,parsed&&typeof parsed==='object'?clean(scrub(parsed)):'[REDACTED OPAQUE INPUT]']}
   catch{return [key,'[REDACTED OPAQUE INPUT]']}
  }
  return [key,scrub(item)]
 }))
 return value
}
function content(value:unknown):string{
 if(typeof value==='string')return value
 if(!Array.isArray(value))return ''
 return value.map(part=>{const row=object(part)
  if((row.type==='text'||row.type==='reasoning')&&typeof row.text==='string')return row.text
  if(row.type==='tool-call'&&typeof row.toolName==='string')return `[tool_call ${row.toolName}]`
  if(row.type==='tool-result')return '[tool_result]'
  return ''
 }).filter(Boolean).join('\n')
}
function userText(value:string):string{
 const queries=[...value.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)].map(match=>match[1]!.trim()).filter(Boolean)
 return queries.length?queries.join('\n'):value
}
function parsed(data:Buffer){
 const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data),lines=text.split('\n')
 if(lines.length>maxLines||lines.at(-1)!=='')throw new Error('invalid Cursor transcript framing')
 const rows:{line:number;role:string;text:string;raw:unknown}[]=[]
 for(let i=0;i<lines.length-1;i++){
  const row=object(JSON.parse(lines[i]!) as unknown);depth(row);const message=row.message===undefined?{}:object(row.message)
  const role=typeof row.role==='string'?row.role:typeof row.type==='string'?row.type:''
  if(!role||role.length>256)throw new Error('invalid Cursor transcript role')
  const body=content(message.content) || (typeof row.error==='string'?row.error:'')
  rows.push({line:i+1,role,text:role==='user'?userText(body):body,raw:clean(scrub(row))})
 }
 return rows
}
async function* rawBytes(value:unknown){const data=Buffer.from(JSON.stringify(value));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id}
async function* textBytes(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
export async function* cursorTranscriptRecords(inventory:CursorTranscriptInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 for(let i=start;i<end;i++){
  signal?.throwIfAborted();const file=inventory.files[i]!
  if(file.conflict){yield {type:'failure',code:'conflicting_cursor_transcripts',record:file.relative};yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  const data=read(inventory.root,file.relative,file.identity)
  let rows:ReturnType<typeof parsed>
  try{rows=parsed(data)}catch(error){if(!(error instanceof Error)||!(/^(invalid Cursor|Unexpected|Unterminated)/.test(error.message)||error instanceof SyntaxError))throw error
   yield {type:'failure',code:'invalid_cursor_transcript',record:file.relative}
   yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length};continue}
  const parts=file.relative.split('/'),id=`${parts[0]}/${parts.at(-1)!.replace(/\.jsonl$/,'')}`,title=rows.find(row=>row.role==='user'&&row.text.trim())?.text.trim().slice(0,256)||id
  yield {type:'conversation',id,title,raw:await raw(chunks,scope,{format:'cursor-editor-jsonl',source:file.relative},signal)}
  for(const row of rows){const stored=await chunks.putText(scope,textBytes(row.text),{signal})
   yield {type:'message',conversation:id,id:`line:${row.line}`,role:row.role,timestamp:null,content:stored.id,raw:await raw(chunks,scope,row.raw,signal)}}
  yield {type:'missing',capability:'attachments',code:'cursor_transcript_external_media_not_copied'}
  yield {type:'missing',capability:'history',code:'cursor_transcript_may_omit_editor_store_and_subagents'}
  yield {type:'conversation-end',id,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length}
 }
 if(!inventory.files.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
