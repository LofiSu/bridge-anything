import {prefixTable,matchRange} from './catalog-matcher.ts'
import {inputInteger,storedRef,rangeRef,type CatalogSearchContext,type PublishedConversation,type SearchMessage} from './catalog-reader.ts'
import {fail,type SearchQuery,type SearchPage,type SearchHit} from './catalog-types.ts'
export interface SearchRequest {query:SearchQuery;limit:number;maxBytes:number;scanBudgetBytes:number}
export function searchRequest(query:SearchQuery):SearchRequest {
 if(typeof query.text!=='string'||query.text.length<1||query.text.length>4096)fail('invalid_input')
 if(query.cursor!==undefined&&(typeof query.cursor!=='string'||query.cursor.length>65536))fail('invalid_cursor')
 return {query,limit:inputInteger(query.limit??20,1,100),maxBytes:inputInteger(query.maxBytes??131072,1,262144),scanBudgetBytes:inputInteger(query.scanBudgetBytes??262144,2,1048576)}
}
// [version,phase,conversation ordinal,message ordinal,processed units,KMP prefix].
// 0=start(allzero); 1=before first message(c>0); 2=active(c,m>0);
// 3=after message(c,m>0,offset/prefix0); 4=after conversation(c>0,m/offset/prefix0).
type Progress=[number,number,number,number,number,number]
function progress(value:unknown,needleLength:number):Progress {
 if(!Array.isArray(value)||value.length!==6||value[0]!==1||value.some(n=>typeof n!=='number'||!Number.isSafeInteger(n)||n<0))fail('invalid_cursor')
 const p=value as Progress,[,phase,c,m,offset,prefix]=p
 if(phase>4||prefix>=needleLength||prefix>offset)fail('invalid_cursor')
 if(phase===0){if(c||m||offset||prefix)fail('invalid_cursor')}
 else if(!c||((phase===1||phase===4)&&(m||offset||prefix))||((phase===2||phase===3)&&!m)||(phase===3&&(offset||prefix)))fail('invalid_cursor')
 return p
}
const yieldLoop=()=>new Promise<void>(resolve=>setImmediate(resolve))
export async function searchPublished(context:CatalogSearchContext,request:SearchRequest):Promise<SearchPage>{
 const {query,limit,maxBytes,scanBudgetBytes}=request,table=prefixTable(query.text)
 const binding=context.binding({v:1,operation:'search',text:query.text,limit,maxBytes,scanBudgetBytes})
 let p:Progress=query.cursor===undefined?[1,0,0,0,0,0]:progress(context.uncursor(query.cursor,binding),query.text.length)
 const initial=[...p]
 const advanced=()=>p.some((n,i)=>n!==initial[i])
 let conversation:PublishedConversation|undefined,message:SearchMessage|undefined,rows=0,scannedBytes=0,scannedRecords=0,exhausted=false
 const items:SearchHit[]=[]
 const select=<T>(read:()=>T|undefined):T|undefined=>{if(rows>=64)throw new Error('Internal metadata budget exceeded');const row=context.snapshot(read);if(row!==undefined)rows++;return row}
 const envelope=(state:Progress|null,hits:readonly SearchHit[]=items):SearchPage=>({revision:context.revision,items:hits,nextCursor:state===null?null:context.cursor(binding,state),scannedBytes,scannedRecords})
 const fits=(page:SearchPage)=>Buffer.byteLength(JSON.stringify(page))<=maxBytes
 context.check()
 // Reserve enough room for an empty advancing page before doing any body work.
 if(!fits(envelope(p)))fail('budget_exceeded')
 if(p[1]!==0){conversation=select(()=>context.conversationAnchor(p[2]));if(!conversation)fail('invalid_cursor')}
 if(p[1]===2||p[1]===3){message=select(()=>context.messageAnchor(conversation!.id,p[3]));if(!message)fail('invalid_cursor')}
 while(rows<64){
  // Once results exist, reserve the worst bounded progress/counter envelope before
  // scanning another record. Otherwise later zero-hit work could make an already
  // fitting hit page fail, even though returning it immediately would be valid.
  if((items.length||advanced())&&!fits({...envelope([1,2,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,4095]),scannedBytes:scanBudgetBytes,scannedRecords:64}))break
  context.check()
  if(p[1]===0||p[1]===4){
   const c=select(()=>context.nextConversation(conversation?.id??null))
   if(!c){exhausted=true;break}
   conversation=c;message=undefined;p=[1,1,c.ordinal,0,0,0]
   await yieldLoop();context.check();continue
  }
  if(p[1]===1||p[1]===3){
   const m=select(()=>context.nextMessage(conversation!.id,p[1]===3?message!:null))
   if(!m){message=undefined;p=[1,4,conversation!.ordinal,0,0,0];continue}
   message=m;p=[1,2,conversation!.ordinal,m.ordinal,0,0]
  }
  if(p[1]!==2||!message)fail('invalid_cursor')
  const before=[...p] as Progress
  const ref=storedRef(()=>context.chunks.stat(context.scope,message!.content))
  if(ref.kind!=='text')fail('invalid_reference')
  const total=ref.codeUnits!
  if(!Number.isSafeInteger(total)||total<0)fail('unsafe_store')
  if(p[4]>total||(p[4]===total&&total!==0)||p[5]>p[4])fail('invalid_cursor')
  scannedRecords++
  let hit=false
  while(p[4]<total&&scannedBytes+2<=scanBudgetBytes){
   context.check()
   let count=Math.min(16384,Math.floor((scanBudgetBytes-scannedBytes)/2),total-p[4])
   // Progress itself occupies response bytes. Near a tight envelope, process one
   // unit at a time so an available fitting zero-hit continuation is not lost to
   // larger numeric offsets/counters. Ordinary pages keep full bounded ranges.
   const projected:Progress=[1,2,p[2],p[3],p[4]+count,Math.min(query.text.length-1,p[5]+count)]
   if(!fits({...envelope(projected),scannedBytes:scannedBytes+count*2}))count=1
   const rangeBefore=[...p] as Progress,bytesBefore=scannedBytes
   const page=storedRef(()=>context.chunks.readText(context.scope,message!.content,{offsetCodeUnits:p[4],maxCodeUnits:count}))
   rangeRef(page.ref,ref)
   if(page.offsetCodeUnits!==p[4]||page.content.length!==count||page.nextOffsetCodeUnits!==(p[4]+count===total?null:p[4]+count))fail('unsafe_store')
   const match=matchRange(query.text,table,page.content,p[5]);p[4]+=match.used;p[5]=match.matched;scannedBytes+=match.used*2
   context.check();await yieldLoop();context.check()
   if(!match.hit){
    const after:Progress=p[4]===total?[1,3,p[2],p[3],0,0]:p
    if(!fits(envelope(after))){
     p=rangeBefore;scannedBytes=bytesBefore
     if(!items.length&&!advanced())fail('budget_exceeded')
     return finish()
    }
   }
   if(match.hit){
    const item:SearchHit={conversation:conversation!.id,message:message.id,content:message.content,offsetCodeUnits:p[4]-query.text.length,...(message.latest===null?{}:{inLatestSource:message.latest===1})}
    const after:Progress=[1,3,p[2],p[3],0,0]
    if(!fits(envelope(after,[...items,item]))){
     p=before
     // Earlier zero-hit messages can inflate this response's counters enough to
     // exclude a hit that fits on a fresh page. Preserve that completed work and
     // retry only this message; a lone unreturnable hit still fails explicitly.
     if(!items.length&&(scannedRecords===1||!advanced()))fail('budget_exceeded')
     return finish()
    }
    items.push(item);p=after;hit=true;break
   }
  }
  if(hit){if(items.length===limit)break}
  else if(p[4]===total)p=[1,3,p[2],p[3],0,0]
  else break
  if(scannedBytes+2>scanBudgetBytes)break
  await yieldLoop();context.check()
 }
 return finish()
 function finish(){context.check();const page=envelope(exhausted?null:p);if(!fits(page))fail('budget_exceeded');return page}
}
