import { createHash } from 'node:crypto'
import type { ArchiveChunkStore,ChunkScope } from './chunk-store.ts'
import type { CatalogAttachmentStore } from './catalog-attachments.ts'
import { parseJsonStream } from './json-stream.ts'
import type { ExistingAttachment,RecordInput } from './catalog-types.ts'
import { GeminiReplay,GeminiSourceError,rawSource,verifyGeminiFile,type GeminiInventory } from './catalog-gemini-parser.ts'

export {geminiInventory,type GeminiInventory} from './catalog-gemini-parser.ts'
export const geminiAdapterVersion='gemini-cli-json-jsonl-v2-replay-1'
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex')
const maxRecordBytes=4*1024*1024,maxInlineBytes=8*1024*1024
const validMime=(s:unknown):s is string=>typeof s==='string'&&/^[a-z][a-z0-9.+-]*\/[a-z0-9.+-]{1,100}$/.test(s)&&s.length<=128
async function* jsonBytes(value:string){const bytes=Buffer.from(value);for(let i=0;i<bytes.length;i+=65536)yield bytes.subarray(i,i+65536)}
async function sealRaw(chunks:ArchiveChunkStore,scope:ChunkScope,value:string,signal?:AbortSignal){
 return (await chunks.putRaw(scope,parseJsonStream(jsonBytes(value),{signal}),{signal})).id
}
async function* textChunks(text:string){for(let i=0;i<text.length;i+=16384)yield text.slice(i,i+16384)}
function parts(value:unknown):unknown[]{
 if(Array.isArray(value))return value
 if(value&&typeof value==='object')return [value]
 return []
}
function textPart(value:unknown):string{
 if(typeof value==='string')return value
 if(!value||typeof value!=='object')return ''
 const item=value as Record<string,unknown>
 return typeof item.text==='string'?item.text:''
}
function projection(record:Record<string,unknown>):string{
 const primary=typeof record.content==='string'?record.content:parts(record.content).map(textPart).filter(Boolean).join('\n')
 if(primary)return primary
 return typeof record.displayContent==='string'?record.displayContent:parts(record.displayContent).map(textPart).filter(Boolean).join('\n')
}
function mediaParts(record:Record<string,unknown>):unknown[]{
 const result=[...parts(record.content),...parts(record.displayContent)]
 if(Array.isArray(record.toolCalls))for(const call of record.toolCalls)if(call&&typeof call==='object')result.push(...parts((call as Record<string,unknown>).result))
 return result
}
async function media(record:Record<string,unknown>,scope:ChunkScope,store:CatalogAttachmentStore,signal?:AbortSignal){
 const attachments:ExistingAttachment[]=[],issues:string[]=[]
 let index=0
 for(const part of mediaParts(record)){
  if(!part||typeof part!=='object'||Array.isArray(part))continue
  const item=part as Record<string,unknown>
  if(item.fileData!==undefined){issues.push('gemini_filedata_reference_only');continue}
  if(item.inlineData===undefined)continue
  if(attachments.length>=128){issues.push('gemini_inline_limit');continue}
  const data=item.inlineData
  if(!data||typeof data!=='object'||Array.isArray(data)){issues.push('gemini_inline_invalid');continue}
  const typed=data as Record<string,unknown>
  if(!validMime(typed.mimeType)||typeof typed.data!=='string'||typed.data.length>Math.ceil(maxInlineBytes*4/3)+4||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(typed.data)){
   issues.push('gemini_inline_invalid');continue
  }
  const bytes=Buffer.from(typed.data,'base64')
  if(bytes.length>maxInlineBytes||bytes.toString('base64')!==typed.data){issues.push('gemini_inline_invalid');continue}
  const sha256=hash(bytes),extension=typed.mimeType==='image/png'?'png':typed.mimeType==='image/jpeg'?'jpg':typed.mimeType==='image/webp'?'webp':'bin'
  const attachment:ExistingAttachment={id:`inline-${index++}-${sha256.slice(0,16)}`,fileName:`inline-${index}.${extension}`,sha256,size:bytes.length}
  await store.put(scope,attachment,(async function*(){for(let offset=0;offset<bytes.length;offset+=65536)yield bytes.subarray(offset,offset+65536)})(),signal)
  attachments.push(attachment)
 }
 return {attachments,issues}
}
function stamp(value:unknown):string|null{
 if(value===undefined||value===null)return null
 if(typeof value!=='string'||value.length>256||Number.isNaN(Date.parse(value)))return null
 return value
}
export async function* geminiRecords(root:string,inventory:GeminiInventory,start:number,end:number,scope:ChunkScope,chunks:ArchiveChunkStore,attachments:CatalogAttachmentStore,signal?:AbortSignal):AsyncGenerator<RecordInput>{
 const seen=new Set<string>()
 for(let i=0;i<end;i++){
  signal?.throwIfAborted();const file=inventory.files[i]!
  if(i<start){
   const replay=new GeminiReplay()
   try{await replay.load(file,root,signal);seen.add(`${replay.metadata.projectHash}:${replay.metadata.sessionId}`)}
   catch(error){if(!(error instanceof GeminiSourceError))throw error}
   finally{replay.close()}
   continue
  }
  const replay=new GeminiReplay()
  try{
   fileWork: {
   try{await replay.load(file,root,signal)}
   catch(error){if(!(error instanceof GeminiSourceError))throw error;yield {type:'failure',code:'invalid_gemini_source',record:file.relative};break fileWork}
   const identity=`${replay.metadata.projectHash}:${replay.metadata.sessionId}`
   if(seen.has(identity)){yield {type:'failure',code:'gemini_duplicate_session',record:file.relative};break fileWork}
   seen.add(identity)
   const conversationId=replay.metadata.sessionId!
   let physical:string
   try{physical=(await chunks.putRaw(scope,rawSource(file),{signal})).id}
   catch(error){if(!(error instanceof Error)||!(/invalid_json|budget_exceeded/.test(error.message)))throw error;yield {type:'failure',code:'invalid_gemini_raw',record:file.relative};break fileWork}
   verifyGeminiFile(file,root)
   const title=(replay.metadata.summary||conversationId).slice(0,4096)
   yield {type:'conversation',id:conversationId,title,raw:physical}
   for(const record of replay.messages()){
    signal?.throwIfAborted()
    const messageId=record.id
    if(typeof messageId!=='string'||!messageId.length||messageId.length>4096)throw new GeminiSourceError('invalid message id')
    const content=projection(record)
    if(Buffer.byteLength(content,'utf16le')>maxRecordBytes*2)throw new GeminiSourceError('projected text too large')
    const raw=await sealRaw(chunks,scope,JSON.stringify(record),signal)
    const contentRef=(await chunks.putText(scope,textChunks(content),{signal})).id
    const found=await media(record,scope,attachments,signal)
    yield {type:'message',conversation:conversationId,id:messageId,role:typeof record.type==='string'?record.type:'unknown',
      timestamp:stamp(record.timestamp),content:contentRef,raw,attachments:found.attachments}
    for(const issue of found.issues){yield {type:'failure',code:issue,record:`${file.relative}:${messageId}`};yield {type:'missing',capability:'attachments',code:issue}}
   }
   yield {type:'conversation-end',id:conversationId,semantics:'snapshot-retain'}
   for(const issue of replay.issues)yield {type:'failure',code:issue,record:file.relative}
   }
  }finally{replay.close()}
  yield {type:'checkpoint',position:String(i+1),sourceFingerprint:inventory.fingerprint,inventoryComplete:i+1===inventory.files.length}
 }
 if(inventory.files.length===0&&start===0){yield {type:'checkpoint',position:'done',sourceFingerprint:inventory.fingerprint,inventoryComplete:true}}
}
