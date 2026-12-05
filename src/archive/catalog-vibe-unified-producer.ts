import {createHash} from 'node:crypto'
import {lstatSync,readdirSync,realpathSync} from 'node:fs'
import {join,parse,resolve,sep} from 'node:path'
import type {ArchiveChunkStore,ChunkScope} from './chunk-store.ts'
import type {RecordInput} from './catalog-types.ts'
import {parseJsonStream} from './json-stream.ts'
import {clean} from './store.ts'
import {readVibeUnifiedGeneration,type VibeUnifiedSnapshot} from './vibe-unified-snapshot.ts'

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const privateDir=(path:string)=>{const stat=lstatSync(path);if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o077)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw new Error('unsafe Vibe Unified directory')}
function rootPath(configured:string){const root=resolve(configured);let current=parse(root).root
 for(const part of root.slice(current.length).split(sep).filter(Boolean)){const stat=lstatSync(current);if((stat.mode&0o022)!==0&&!(stat.uid===0&&(stat.mode&0o1000)!==0))throw new Error('unsafe Vibe Unified ancestor');current=join(current,part);const child=lstatSync(current);if(!child.isDirectory()||child.isSymbolicLink())throw new Error('unsafe Vibe Unified ancestor')}
 privateDir(root);if(realpathSync(root)!==root)throw new Error('unsafe Vibe Unified root');return root}
type Session={name:string;snapshot:VibeUnifiedSnapshot}
export type VibeUnifiedInventory={root:string;sessions:readonly Session[];fingerprint:string}
export const vibeUnifiedAdapterVersion='vibe-0634fdb-unified-generation-1'
export function vibeUnifiedInventory(configuredRoot:string):VibeUnifiedInventory{
 const root=rootPath(configuredRoot),sessions:Session[]=[];let seen=0
 for(const entry of readdirSync(root,{withFileTypes:true})){
  if(++seen>4096||entry.isSymbolicLink())throw new Error('unsafe Vibe Unified entry')
  if(!entry.isDirectory()||entry.name.startsWith('child-'))continue
  if(!/^[A-Za-z0-9_-]{1,256}$/.test(entry.name)||sessions.length>=256)throw new Error('unsafe Vibe Unified session')
  const directory=join(root,entry.name);privateDir(directory)
  const snapshot=readVibeUnifiedGeneration(directory)
  if(snapshot.sessionId!==entry.name)throw new Error('Vibe Unified session identity mismatch')
  sessions.push({name:entry.name,snapshot})
 }
 sessions.sort((a,b)=>a.name.localeCompare(b.name))
 return {root,sessions,fingerprint:hash([root,sessions.map(item=>[item.name,item.snapshot.fingerprint])])}
}
async function* bytes(value:unknown){const data=Buffer.from(JSON.stringify(clean(value)));for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){return (await chunks.putRaw(scope,parseJsonStream(bytes(value),{signal}),{signal})).id}
async function* text(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
function content(entry:Record<string,unknown>){const blocks=entry.content
 if(typeof blocks==='string')return blocks
 if(Array.isArray(blocks))return blocks.filter(value=>value&&typeof value==='object').map(value=>{const part=value as Record<string,unknown>;return typeof part.text==='string'?part.text:''}).filter(Boolean).join('\n')
 return typeof entry.text==='string'?entry.text:''}
export async function* vibeUnifiedRecords(inventory:VibeUnifiedInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 for(let i=start;i<end;i++){
  signal?.throwIfAborted();const item=inventory.sessions[i]!,fresh=readVibeUnifiedGeneration(join(inventory.root,item.name))
  if(fresh.fingerprint!==item.snapshot.fingerprint)throw new Error('Vibe Unified source changed')
  const conversation=item.snapshot.sessionId,metadata=item.snapshot.metadata,title=typeof metadata.title==='string'&&metadata.title?metadata.title:conversation
  yield {type:'conversation',id:conversation,title,raw:await raw(chunks,scope,{format:'vibe-unified-generation',metadata},signal)}
  for(const [index,entry] of item.snapshot.entries.entries()){
   const id=typeof entry.id==='string'&&entry.id?`${entry.id}#${index}`:`entry:${index}`
   const body=content(entry)
   const stored=await chunks.putText(scope,text(body),{signal})
   yield {type:'message',conversation,id,role:typeof entry.role==='string'?entry.role:typeof entry.type==='string'?entry.type:'event',timestamp:null,content:stored.id,raw:await raw(chunks,scope,entry,signal)}
  }
  yield {type:'missing',capability:'attachments',code:'vibe_unified_external_artifacts_not_copied'}
  yield {type:'conversation-end',id:conversation,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.sessions.length}
 }
 if(!inventory.sessions.length&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
