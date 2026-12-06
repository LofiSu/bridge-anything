import {createHash} from 'node:crypto'
import {lstatSync,readdirSync,realpathSync} from 'node:fs'
import {join,parse,resolve,sep} from 'node:path'
import type {ArchiveChunkStore,ChunkScope} from './chunk-store.ts'
import type {RecordInput} from './catalog-types.ts'
import {parseJsonStream} from './json-stream.ts'
import {clean} from './store.ts'
import {readVibeUnifiedGeneration,readVibeUnifiedLog,vibeUnifiedLayout,vibeUnifiedUnsupportedLayoutFingerprint} from './vibe-unified-snapshot.ts'

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const privateDir=(path:string)=>{const stat=lstatSync(path);if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o077)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw new Error('unsafe Vibe Unified directory')}
function rootPath(configured:string){const root=resolve(configured);let current=parse(root).root
 for(const part of root.slice(current.length).split(sep).filter(Boolean)){const stat=lstatSync(current);if((stat.mode&0o022)!==0&&!(stat.uid===0&&(stat.mode&0o1000)!==0))throw new Error('unsafe Vibe Unified ancestor');current=join(current,part);const child=lstatSync(current);if(!child.isDirectory()||child.isSymbolicLink())throw new Error('unsafe Vibe Unified ancestor')}
 privateDir(root);if(realpathSync(root)!==root)throw new Error('unsafe Vibe Unified root');return root}
type Session={name:string;fingerprint:string;error?:'unsupported_vibe_unified_layout'}
export type VibeUnifiedInventory={root:string;layout:'generation'|'log';sessions:readonly Session[];children:readonly string[];fingerprint:string}
export const vibeUnifiedAdapterVersion='vibe-0634fdb-unified-generation-1'
export const vibeUnifiedLogAdapterVersion='vibe-0634fdb-unified-log-1'
export function vibeUnifiedInventory(configuredRoot:string):VibeUnifiedInventory{return inventory(configuredRoot,'generation')}
export function vibeUnifiedLogInventory(configuredRoot:string):VibeUnifiedInventory{return inventory(configuredRoot,'log')}
function inventory(configuredRoot:string,layout:'generation'|'log'):VibeUnifiedInventory{
 const root=rootPath(configuredRoot),sessions:Session[]=[],children:string[]=[];let seen=0
 for(const entry of readdirSync(root,{withFileTypes:true})){
  if(++seen>4096||entry.isSymbolicLink())throw new Error('unsafe Vibe Unified entry')
  if(!entry.isDirectory())continue
  if(entry.name.startsWith('child-')){children.push(entry.name);continue}
  if(!/^[A-Za-z0-9_-]{1,256}$/.test(entry.name)||sessions.length>=256)throw new Error('unsafe Vibe Unified session')
  const directory=join(root,entry.name);privateDir(directory)
  let found:'generation'|'log'
  try{found=vibeUnifiedLayout(directory)}catch(error){
   if(!(error instanceof Error)||error.message!=='unsupported Vibe Unified store layout')throw error
   sessions.push({name:entry.name,fingerprint:vibeUnifiedUnsupportedLayoutFingerprint(directory),error:'unsupported_vibe_unified_layout'})
   continue
  }
  if(found!==layout)continue
  const snapshot=layout==='generation'?readVibeUnifiedGeneration(directory):readVibeUnifiedLog(directory)
  if(snapshot.sessionId!==entry.name)throw new Error('Vibe Unified session identity mismatch')
  sessions.push({name:entry.name,fingerprint:snapshot.fingerprint})
 }
 sessions.sort((a,b)=>a.name.localeCompare(b.name))
 children.sort()
 return {root,layout,sessions,children,fingerprint:hash([root,layout,sessions.map(item=>[item.name,item.fingerprint,item.error]),children])}
}
function scrub(value:unknown):unknown{
 if(Array.isArray(value))return value.map(scrub)
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>{
  if(key==='arguments'&&typeof item==='string'){
   try{const parsed=JSON.parse(item) as unknown;return [key,parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?clean(scrub(parsed)):'[REDACTED OPAQUE INPUT]']}
   catch{return [key,'[REDACTED OPAQUE INPUT]']}
  }
  return [key,scrub(item)]
 }))
 return value
}
async function* bytes(value:unknown){const data=Buffer.from(JSON.stringify(clean(scrub(value))));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(bytes(value),{signal}),{signal})).id}
async function* text(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
function content(entry:Record<string,unknown>){const blocks=entry.content
 if(typeof blocks==='string')return blocks
 if(Array.isArray(blocks)){const texts=blocks.filter(value=>value&&typeof value==='object').map(value=>{const part=value as Record<string,unknown>;return typeof part.text==='string'?part.text:''}).filter(Boolean);if(texts.length)return texts.join('\n')}
 const fields=['text','message','name','title','uri']
 const parts=fields.map(key=>entry[key]).filter((value):value is string=>typeof value==='string'&&value.length>0)
 if(entry.type==='plan'&&Array.isArray(entry.items))for(const item of entry.items){if(item&&typeof item==='object'&&typeof (item as Record<string,unknown>).text==='string')parts.push((item as Record<string,string>).text)}
 if(entry.type==='tool_result'&&entry.result!==undefined&&entry.result!==null)parts.push(typeof entry.result==='string'?entry.result:JSON.stringify(clean(entry.result)))
 if(entry.type==='effect'&&entry.state&&typeof entry.state==='object'){
  const state=entry.state as Record<string,unknown>,output=state.output
  if(typeof state.outputText==='string')parts.push(state.outputText)
  else if(output&&typeof output==='object'&&Array.isArray((output as Record<string,unknown>).content))for(const block of (output as {content:unknown[]}).content){if(block&&typeof block==='object'&&(block as Record<string,unknown>).type==='text'&&typeof (block as Record<string,unknown>).text==='string')parts.push((block as Record<string,string>).text)}
 }
 if(entry.type==='error'&&entry.error&&typeof entry.error==='object'){const message=(entry.error as Record<string,unknown>).message;if(typeof message==='string')parts.push(message)}
 return parts.join('\n')}
function timestamp(value:unknown):string|null{if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)return null;const date=new Date(value);return Number.isNaN(date.valueOf())?null:date.toISOString()}
export async function* vibeUnifiedRecords(inventory:VibeUnifiedInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 for(let i=start;i<end;i++){
  signal?.throwIfAborted();const item=inventory.sessions[i]!
  if(item.error){
   if(vibeUnifiedUnsupportedLayoutFingerprint(join(inventory.root,item.name))!==item.fingerprint)throw new Error('Vibe Unified source changed')
   yield {type:'failure',code:item.error,record:item.name}
   yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.sessions.length}
   continue
  }
  const fresh=inventory.layout==='generation'?readVibeUnifiedGeneration(join(inventory.root,item.name)):readVibeUnifiedLog(join(inventory.root,item.name))
  if(fresh.fingerprint!==item.fingerprint)throw new Error('Vibe Unified source changed')
  if(fresh.unreadableLogLines)yield {type:'missing',capability:'history',code:'vibe_unified_unreadable_log_lines'}
  const nativeIds=new Set<string>()
  if(fresh.entries.some(entry=>{if(typeof entry.id!=='string'||!entry.id||nativeIds.has(entry.id))return true;nativeIds.add(entry.id);return false})){
   yield {type:'failure',code:'ambiguous_vibe_unified_entry_identity',record:item.name}
   yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.sessions.length}
   continue
  }
  const conversation=fresh.sessionId,metadata=fresh.metadata,title=typeof metadata.title==='string'&&metadata.title?metadata.title:conversation
  yield {type:'conversation',id:conversation,title,raw:await raw(chunks,scope,{format:`vibe-unified-${inventory.layout}`,metadata},signal)}
  for(const entry of fresh.entries){
   const id=entry.id as string
   const body=content(entry)
   const stored=await chunks.putText(scope,text(body),{signal})
   yield {type:'message',conversation,id,role:typeof entry.role==='string'?entry.role:typeof entry.type==='string'?entry.type:'event',timestamp:timestamp(entry.createdAt??entry.created_at),content:stored.id,raw:await raw(chunks,scope,entry,signal)}
  }
  if(inventory.children.length)yield {type:'missing',capability:'history',code:'vibe_unified_subagent_history_not_copied'}
  yield {type:'missing',capability:'attachments',code:'vibe_unified_external_artifacts_not_copied'}
  yield {type:'conversation-end',id:conversation,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.sessions.length}
 }
 if(!inventory.sessions.length&&start===0){if(inventory.children.length)yield {type:'missing',capability:'history',code:'vibe_unified_subagent_history_not_copied'};yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}}
}
