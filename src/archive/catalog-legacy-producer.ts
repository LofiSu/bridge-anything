import { createHash } from 'node:crypto'
import type { ArchiveStore, ArchiveConversation } from './store.ts'
import type { ArchiveChunkStore, ChunkScope } from './chunk-store.ts'
import { ChunkStoreError } from './chunk-store.ts'
import { parseJsonStream } from './json-stream.ts'
import type { RecordInput, ExistingAttachment } from './catalog-types.ts'
import { CatalogAttachmentStore } from './catalog-attachments.ts'

export const legacyAdapterVersion='v1-parsed-archive-conversion-1'
export type LegacySnapshot = ReturnType<ArchiveStore['snapshot']>
const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
async function* textChunks(value:string):AsyncGenerator<string>{for(let i=0;i<value.length;i+=16384)yield value.slice(i,i+16384)}
class RawProjectionError extends Error {}
async function* bytes(serialized:string):AsyncGenerator<Uint8Array>{
 const encoded=Buffer.from(serialized)
 for(let i=0;i<encoded.length;i+=65536)yield encoded.subarray(i,i+65536)
}
async function raw(chunks:ArchiveChunkStore,scope:ChunkScope,value:unknown,signal?:AbortSignal){
 const serialized=JSON.stringify(value)
 if(typeof serialized!=='string'||serialized.length>16*1024*1024)throw new RawProjectionError('legacy raw conversion limit')
 return (await chunks.putRaw(scope,parseJsonStream(bytes(serialized),{signal}),{signal})).id
}
function recoverableRaw(error:unknown){return error instanceof RawProjectionError ||
 error instanceof ChunkStoreError&&['invalid_json','invalid_input','budget_exceeded'].includes(error.code)}
function valid(value:ArchiveConversation):boolean{
 if(value.messages.length>100000)return false
 const seen=new Set<string>()
 for(const message of value.messages){if(seen.has(message.id))return false;seen.add(message.id)}
 return value.sourceMessageIds===undefined || value.sourceMessageIds.every(id=>seen.has(id))
}

/** One immutable legacy conversation per checkpoint; parsed v1 raw has no original byte provenance. */
export async function* legacyRecords(snapshot:LegacySnapshot,start:number,end:number,legacy:ArchiveStore,
 principal:string,project:string,source:string,scope:ChunkScope,chunks:ArchiveChunkStore,
 attachments:CatalogAttachmentStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 const conversations=snapshot.archive.conversations
 for(let i=start;i<end;i++){
  signal?.throwIfAborted()
  const conversation=conversations[i]!
  if(!valid(conversation)){
   yield {type:'failure',code:'invalid_legacy_conversation',record:hash(conversation.id)}
   yield {type:'checkpoint',position:String(i+1),sourceFingerprint:snapshot.fingerprint,inventoryComplete:i+1===conversations.length}
   continue
  }
  let sealedRaw:string|undefined,rawFailure=false
  const sealed:{content:string;raw?:string;attachments:ExistingAttachment[]}[]=[]
  try{
   if(conversation.raw!==undefined){
    try{sealedRaw=await raw(chunks,scope,conversation.raw,signal)}
    catch(error){if(signal?.aborted||!recoverableRaw(error))throw error;rawFailure=true}
   }
   for(const message of conversation.messages){
    signal?.throwIfAborted()
    const content=(await chunks.putText(scope,textChunks(message.content),{signal})).id
    let messageRaw:string|undefined
    if(message.raw!==undefined){
     try{messageRaw=await raw(chunks,scope,message.raw,signal)}
     catch(error){if(signal?.aborted||!recoverableRaw(error))throw error;rawFailure=true}
    }
    sealed.push({content,...(messageRaw?{raw:messageRaw}:{}),attachments:[]})
   }
  }catch(error){
   if(error instanceof ChunkStoreError && error.code==='cancelled')throw error
   yield {type:'failure',code:'legacy_record_unconvertible',record:hash(conversation.id)}
   yield {type:'checkpoint',position:String(i+1),sourceFingerprint:snapshot.fingerprint,inventoryComplete:i+1===conversations.length}
   continue
  }
  let missingAttachment=false
  for(const [j,message] of conversation.messages.entries()){
   let overflowReported=false
   for(const attachment of message.attachments??[]){
    signal?.throwIfAborted()
    const descriptor:ExistingAttachment={id:attachment.id,fileName:attachment.fileName,sha256:attachment.sha256,size:attachment.size}
    if(sealed[j]!.attachments.length>=64||Buffer.byteLength(JSON.stringify([...sealed[j]!.attachments,descriptor]))>32768){
     missingAttachment=true
     if(!overflowReported){yield {type:'failure',code:'legacy_attachment_metadata_limit',record:hash(`${conversation.id}\0${message.id}`)};overflowReported=true}
     continue
    }
    try{
     await attachments.put(scope,descriptor,legacy.attachmentChunks(principal,project,source,attachment),signal)
     sealed[j]!.attachments.push(descriptor)
    }catch(error){
     if(signal?.aborted)throw error
     missingAttachment=true
     yield {type:'failure',code:'legacy_attachment_unavailable',record:hash(`${conversation.id}\0${message.id}\0${attachment.id}`)}
    }
   }
  }
  yield {type:'conversation',id:conversation.id,title:conversation.title,...(sealedRaw?{raw:sealedRaw}:{})}
  const membership=conversation.sourceMessageIds===undefined?undefined:new Set(conversation.sourceMessageIds)
  for(const [j,message] of conversation.messages.entries()){
   const record=sealed[j]!
   yield {type:'message',conversation:conversation.id,id:message.id,role:message.role,timestamp:message.timestamp,
    content:record.content,...(record.raw?{raw:record.raw}:{}),attachments:record.attachments,
    ...(membership===undefined?{}:{inLatestSource:membership.has(message.id)})}
  }
  yield {type:'conversation-end',id:conversation.id,semantics:membership===undefined?'delta':'snapshot-import'}
  if(rawFailure)yield {type:'failure',code:'legacy_raw_unconvertible',record:hash(conversation.id)}
  if(missingAttachment)yield {type:'missing',capability:'attachments',code:'legacy_attachment_bytes_unavailable'}
  if(i+1===conversations.length)yield {type:'missing',capability:'raw',code:'v1_original_raw_bytes_unavailable'}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:snapshot.fingerprint,inventoryComplete:i+1===conversations.length}
 }
 if(conversations.length===0&&start===0){
  yield {type:'missing',capability:'raw',code:'v1_original_raw_bytes_unavailable'}
  yield {type:'checkpoint',position:'done',sourceFingerprint:snapshot.fingerprint,inventoryComplete:true}
 }
}
