import type {ArchiveChunkStore,ChunkScope,ChunkRef} from './chunk-store.ts'
import {ChunkStoreError} from './chunk-store.ts'
import {fail,string,type TextQuery,type RawQuery,type TextFragment,type RawFragment} from './catalog-types.ts'

export interface PublishedConversation {ordinal:number;id:string;raw:string|null}
export interface PublishedMessage {ordinal:number;content:string;raw:string|null}
/** Internal capabilities constructed by ArchiveCatalog only. No public caller may
 * supply a key, revision, SQL callback or an unchecked blob identifier. */
export interface CatalogReadContext {
 scope:Readonly<ChunkScope>;revision:number;chunks:ArchiveChunkStore
 check:()=>void
 snapshot:<T>(read:()=>T)=>T
 conversation:(id:string)=>PublishedConversation|undefined
 message:(conversation:string,id:string)=>PublishedMessage|undefined
 cursor:(binding:string,position:unknown)=>string
 uncursor:(value:unknown,binding:string)=>unknown
 binding:(request:unknown)=>string
}
export interface SearchMessage extends PublishedMessage {id:string;grp:number;pos:number;latest:number|null}
export interface CatalogSearchContext extends CatalogReadContext {
 conversationAnchor:(ordinal:number)=>PublishedConversation|undefined
 nextConversation:(after:string|null)=>PublishedConversation|undefined
 messageAnchor:(conversation:string,ordinal:number)=>SearchMessage|undefined
 nextMessage:(conversation:string,after:SearchMessage|null)=>SearchMessage|undefined
}
export interface FragmentRequest {query:TextQuery|RawQuery;max:number;maxBytes:number}
export function inputInteger(value:unknown,min:number,max:number):number {
 if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)fail('invalid_input');return value
}
/** Validate even when a source has no head. */
export function fragmentRequest(query:TextQuery|RawQuery):FragmentRequest {
 string(query.conversation,4096)
 if(query.type==='text'||query.message!==undefined)string(query.message,4096)
 if(query.cursor!==undefined&&(typeof query.cursor!=='string'||query.cursor.length>65536))fail('invalid_cursor')
 return {query,max:query.type==='text'?inputInteger(query.maxCodeUnits??16384,1,32768):inputInteger(query.maxDataBytes??32768,1,65536),maxBytes:inputInteger(query.maxBytes??131072,1,262144)}
}
export function storedRef<T>(read:()=>T):T {
 try{return read()}catch(e){if(e instanceof ChunkStoreError){if(e.code==='forbidden'||e.code==='write_conflict'||e.code==='unsafe_store'||e.code==='budget_exceeded')fail(e.code);fail('invalid_reference')}throw e}
}
export function rangeRef(actual:ChunkRef,expected:ChunkRef){
 if(actual.id!==expected.id||actual.kind!==expected.kind||actual.bytes!==expected.bytes||actual.sha256!==expected.sha256||actual.codeUnits!==expected.codeUnits||actual.tokenSha256!==expected.tokenSha256)fail('unsafe_store')
}
function fits(value:unknown,maxBytes:number){return Buffer.byteLength(JSON.stringify(value))<=maxBytes}
/** All candidates hold at most one bounded range. Keeping a known fitting lower
 * bound is safe even when appending a low surrogate shortens JSON's UTF8 encoding. */
function fit<T>(length:number,maxBytes:number,reply:(size:number)=>T,first=1):T {
 const whole=reply(length);if(fits(whole,maxBytes))return whole
 if(length===0)fail('budget_exceeded')
 let low=first,high=length-1,best=reply(first)
 if(!fits(best,maxBytes))fail('budget_exceeded')
 while(low<=high){const mid=Math.floor((low+high)/2),candidate=reply(mid);if(fits(candidate,maxBytes)){best=candidate;low=mid+1}else high=mid-1}
 return best
}
export async function readPublishedFragment(context:CatalogReadContext,request:FragmentRequest):Promise<TextFragment|RawFragment> {
 const {query,max,maxBytes}=request
 context.check()
 const target=context.snapshot(()=>{
  const c=context.conversation(query.conversation);if(!c)fail('record_not_found')
  const m=query.message===undefined?undefined:context.message(c.id,query.message)
  if(query.message!==undefined&&!m)fail('record_not_found')
  const ref=query.type==='text'?m!.content:(m?m.raw:c.raw)
  if(ref===null)fail('raw_unavailable')
  return {conversation:c.ordinal,message:m?.ordinal??0,ref}
 })
 const binding=context.binding({v:1,operation:query.type,conversation:query.conversation,message:query.message??null,max,maxBytes})
 let offset=0
 if(query.cursor!==undefined){
  const p=context.uncursor(query.cursor,binding)
  if(!Array.isArray(p)||p.length!==4||p[0]!==1||p[1]!==target.conversation||p[2]!==target.message||typeof p[3]!=='number'||!Number.isSafeInteger(p[3])||p[3]<1)fail('invalid_cursor')
  offset=p[3]
 }
 context.check()
 const ref=storedRef(()=>context.chunks.stat(context.scope,target.ref))
 if(ref.kind!==(query.type==='text'?'text':'raw-json'))fail('invalid_reference')
 const total=query.type==='text'?ref.codeUnits!:ref.bytes
 if(!Number.isSafeInteger(total)||total<0)fail('unsafe_store')
 if(offset>total||(query.cursor!==undefined&&offset===total))fail('invalid_cursor')
 const count=Math.min(max,total-offset)
 const next=(size:number)=>offset+size===total?null:context.cursor(binding,[1,target.conversation,target.message,offset+size])
 let reply:TextFragment|RawFragment
 if(query.type==='text'){
  const page=storedRef(()=>context.chunks.readText(context.scope,target.ref,{offsetCodeUnits:offset,maxCodeUnits:Math.max(1,count)}));rangeRef(page.ref,ref)
  if(page.offsetCodeUnits!==offset||page.content.length!==count||page.nextOffsetCodeUnits!==(offset+count===total?null:offset+count))fail('unsafe_store')
  // A complete leading pair is four UTF8 bytes; the high surrogate alone is a
  // six-byte JSON escape. Test the smallest feasible UTF16 prefix, not always one.
  const high=page.content.charCodeAt(0),low=page.content.charCodeAt(1),first=count>=2&&high>=0xd800&&high<=0xdbff&&low>=0xdc00&&low<=0xdfff?2:1
  reply=fit(count,maxBytes,n=>({revision:context.revision,content:page.content.slice(0,n),offsetCodeUnits:offset,totalCodeUnits:total,nextCursor:next(n)}),first)
 }else{
  const page=storedRef(()=>context.chunks.readRaw(context.scope,target.ref,{offsetBytes:offset,maxBytes:Math.max(1,count)}));rangeRef(page.ref,ref)
  if(page.offsetBytes!==offset||page.bytes.byteLength!==count||page.nextOffsetBytes!==(offset+count===total?null:offset+count))fail('unsafe_store')
  reply=fit(count,maxBytes,n=>({revision:context.revision,encoding:'base64' as const,data:page.bytes.subarray(0,n).toString('base64'),offsetBytes:offset,totalBytes:total,nextCursor:next(n)}))
 }
 context.check()
 await new Promise<void>(resolve=>setImmediate(resolve))
 // This check deliberately occurs outside the selector's completed read snapshot.
 context.check()
 return reply
}
