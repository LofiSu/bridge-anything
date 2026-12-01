/** Standalone synthetic acceptance: node --max-old-space-size=96 test/helpers/archive-catalog-scale.ts */
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {ArchiveCatalog,type RecordInput,type Conversation} from '../../src/archive/catalog.ts'
import {ArchiveChunkStore} from '../../src/archive/chunk-store.ts'
import type {JsonToken} from '../../src/archive/json-stream.ts'
const scope={principal:'owner',project:'scale',source:'synthetic'},root=realpathSync(mkdtempSync(join(tmpdir(),'catalog-scale-')))
const chunks=new ArchiveChunkStore(root,{authorize:()=>true}),catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks})
const started=performance.now()
const phase=(name:string)=>console.log('CATALOG_SCALE_PHASE',JSON.stringify({name,elapsedMs:Math.round(performance.now()-started)}))
const count=17000,title='T'.repeat(4096),piece='x'.repeat(16384),pieces=512
let logicalBytes=0,peakHeap=0,peakRss=0
function sample(){const m=process.memoryUsage();peakHeap=Math.max(peakHeap,m.heapUsed);peakRss=Math.max(peakRss,m.rss)}
const id=(i:number)=>'c'+String(i).padStart(6,'0')
const begin=()=>catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'start',manifest:{history:true,raw:false,attachments:false}})
const checkpoint:RecordInput={type:'checkpoint',position:'final',sourceFingerprint:'fp',inventoryComplete:true}
const publish=(job:string)=>catalog.command(scope,{type:'publish',job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
try{
 const text=await chunks.putText(scope,(async function*(){for(let i=0;i<pieces;i++){yield piece;sample()}})())
 const raw=await chunks.putRaw(scope,(async function*():AsyncGenerator<JsonToken>{yield{kind:'string-start'};for(let i=0;i<pieces;i++){yield{kind:'string-chunk',value:piece};sample()}yield{kind:'string-end'}})())
 assert.equal(text.codeUnits,8*1024**2);assert.ok(raw.bytes>8*1024**2)
 const expected=(i:number,updated:boolean):Conversation=>({id:id(i),title,...(i===0?{raw:raw.id}:{}),messageCount:i===0?1:0,sourceMessageCount:i===0&&!updated?1:0,retainedMessageCount:i===0&&updated?1:0})
 async function* source():AsyncGenerator<RecordInput>{
  for(let i=0;i<count;i++){
   const c:RecordInput={type:'conversation',id:id(i),title,...(i===0?{raw:raw.id}:{})}
   // Logical normalized metadata bytes, excluding SQLite/index/WAL overhead and blobs.
   logicalBytes+=Buffer.byteLength(JSON.stringify(expected(i,false)))
   yield c;if(i===0)yield{type:'message',conversation:id(0),id:'m',role:'user',timestamp:null,content:text.id,raw:raw.id}
   yield{type:'conversation-end',id:id(i),semantics:'snapshot-retain'};if(i%128===0)sample()
  }
  yield checkpoint
 }
 async function verify(updated:boolean){
  const reopened=new ArchiveCatalog(root,{authorize:()=>true,chunks}),actual=createHash('sha256'),wanted=createHash('sha256');let cursor:string|undefined,seen=0,last=''
  do{const page=await reopened.query(scope,{type:'list',limit:100,maxBytes:262144,...(cursor?{cursor}:{})});for(const c of page.items){actual.update(JSON.stringify(c)+'\n');wanted.update(JSON.stringify(expected(seen,updated))+'\n');last=c.id;seen++}sample();cursor=page.nextCursor??undefined}while(cursor)
  assert.equal(seen,count);assert.equal(last,id(count-1));const sha256=actual.digest('hex');assert.equal(sha256,wanted.digest('hex'));return{count:seen,last,sha256}
 }
 phase('blobs-sealed');const job=await begin();await catalog.stage(scope,job.job,source());await publish(job.job);assert.ok(logicalBytes>64*1024**2)
 phase('initial-published');const initial=await verify(false);phase('initial-verified')
 const update=await begin();assert.equal(update.state,'preparing');const token=await catalog.command(scope,{type:'resume-token',job:update.job});await catalog.command(scope,{type:'resume',job:update.job,token:token.resume!,sourceFingerprint:'fp',adapterVersion:'v1'})
 await catalog.stage(scope,update.job,(async function*():AsyncGenerator<RecordInput>{yield{type:'conversation',id:id(0),title};yield{type:'conversation-end',id:id(0),semantics:'snapshot-retain'};yield checkpoint})());await publish(update.job)
 phase('update-published');const updated=await verify(true);phase('update-verified');const messages=(await catalog.query(scope,{type:'records',conversation:id(0)})).items
 assert.equal(messages[0]?.content,text.id);assert.equal(messages[0]?.raw,raw.id);assert.equal(messages[0]?.inLatestSource,false)
 let offset=0;const textHash=createHash('sha256')
 do{const page=chunks.readText(scope,text.id,{offsetCodeUnits:offset,maxCodeUnits:16384});textHash.update(Buffer.from(page.content,'utf16le'));sample();if(page.nextOffsetCodeUnits===null)break;offset=page.nextOffsetCodeUnits}while(true)
 assert.equal(textHash.digest('hex'),text.sha256)
 offset=0;const rawHash=createHash('sha256')
 do{const page=chunks.readRaw(scope,raw.id,{offsetBytes:offset,maxBytes:65536});rawHash.update(page.bytes);sample();if(page.nextOffsetBytes===null)break;offset=page.nextOffsetBytes}while(true)
 assert.equal(rawHash.digest('hex'),raw.sha256)
 const maxRssBytes=process.resourceUsage().maxRSS*1024;assert.ok(peakHeap<96*1024**2);assert.ok(maxRssBytes<384*1024**2)
 console.log('CATALOG_SCALE_EVIDENCE',JSON.stringify({logicalMetadataBytes:logicalBytes,conversations:count,textCodeUnits:text.codeUnits,rawBytes:raw.bytes,initial,updated,peakHeapBytes:peakHeap,peakSampledRssBytes:peakRss,maxRssBytes,node:process.version,heapLimitMiB:96,sqliteCacheKiBPerConnection:1024,sourceCollections:'none; generator and <=100-row/262144-byte query pages',limitation:'synthetic observations, not an absolute bound or native-source acceptance'}))
}finally{rmSync(root,{recursive:true,force:true})}
