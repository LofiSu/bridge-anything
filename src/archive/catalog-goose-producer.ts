import {gooseV2Read,type GooseV2Inventory} from './goose.ts'
import {parseJsonStream} from './json-stream.ts'
import {ChunkStoreError,type ArchiveChunkStore,type ChunkScope} from './chunk-store.ts'
import type {RecordInput} from './catalog-types.ts'

export const gooseAdapterVersion='goose-file-v2-normalized-1'
async function* rawBytes(value:unknown){
 const bytes=Buffer.from(JSON.stringify(value))
 for(let i=0;i<bytes.length;i+=65536)yield bytes.subarray(i,i+65536)
}
async function raw(store:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){
 return (await store.putRaw(scope,parseJsonStream(rawBytes(value),{signal}),{signal})).id
}
async function* textChunks(value:string){for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
export async function* gooseRecords(root:string,inventory:GooseV2Inventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 if(start===0)yield {type:'missing',capability:'attachments',code:'goose_media_not_copied'}
 for(let i=start;i<end;i++){
  signal?.throwIfAborted()
  const entry=inventory.files[i]!
  let conversation
  try{conversation=gooseV2Read(root,entry,inventory.format)}
  catch(error){
   if(error instanceof Error&&/source changed|unsafe Goose/.test(error.message))throw error
   yield {type:'failure',code:'invalid_goose_source',record:entry.relative}
   yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length}
   continue
  }
  let conversationRaw:string,sealed:{content:string;raw:string}[]
  try{
   conversationRaw=await raw(chunks,scope,conversation.raw,signal)
   sealed=[]
   for(const message of conversation.messages){
    signal?.throwIfAborted()
    sealed.push({content:(await chunks.putText(scope,textChunks(message.content),{signal})).id,raw:await raw(chunks,scope,message.raw,signal)})
   }
  }catch(error){
   if(!(error instanceof ChunkStoreError)||!['invalid_json','invalid_input','budget_exceeded'].includes(error.code))throw error
   yield {type:'failure',code:'invalid_goose_raw',record:entry.relative}
   yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length}
   continue
  }
  yield {type:'conversation',id:conversation.id,title:conversation.title,raw:conversationRaw}
  for(const [index,message] of conversation.messages.entries())yield {type:'message',conversation:conversation.id,id:message.id,role:message.role,timestamp:message.timestamp??null,content:sealed[index]!.content,raw:sealed[index]!.raw}
  yield {type:'conversation-end',id:conversation.id,semantics:'snapshot-retain'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length}
 }
 if(inventory.files.length===0&&start===0)yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}
}
