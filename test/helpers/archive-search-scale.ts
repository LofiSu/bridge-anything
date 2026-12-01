/** Standalone acceptance: node --max-old-space-size=96 test/helpers/archive-search-scale.ts */
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {ArchiveChunkStore} from '../../src/archive/chunk-store.ts'
import {ArchiveCatalog,type RecordInput} from '../../src/archive/catalog.ts'
import {serializeJsonTokens,type JsonToken} from '../../src/archive/json-stream.ts'
const root=realpathSync(mkdtempSync(join(tmpdir(),'search-scale-'))),scope={principal:'owner',project:'scale',source:'synthetic'},chunks=new ArchiveChunkStore(root,{authorize:()=>true}),catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks})
const size=16384,pieces=512,early='ABABAC',pageNeedle='PAGE-CROSS',tail='TAIL\ud800\0END',tailOffset=size*pieces-tail.length
function textPiece(i:number){let value='x'.repeat(size);if(i===0){value=value.slice(0,4093)+pageNeedle+value.slice(4093+pageNeedle.length);value=value.slice(0,-3)+early.slice(0,3)};if(i===1)value=early.slice(3)+value.slice(3);if(i===pieces-1)value=value.slice(0,-tail.length)+tail;return value}
const rawPiece='中😀\\"\n'.repeat(2731).slice(0,size)
async function* rawSource():AsyncGenerator<JsonToken>{yield {kind:'string-start'};for(let i=0;i<pieces;i++)yield {kind:'string-chunk',value:rawPiece};yield {kind:'string-end'}}
let peakHeap=0,peakRss=0,readCalls=0,readUnits=0
function sample(){const m=process.memoryUsage();peakHeap=Math.max(peakHeap,m.heapUsed);peakRss=Math.max(peakRss,m.rss)}
try{
 const wantedText=createHash('sha256'),body=await chunks.putText(scope,(async function*(){for(let i=0;i<pieces;i++){const text=textPiece(i);wantedText.update(Buffer.from(text,'utf16le'));sample();yield text}})());assert.equal(body.sha256,wantedText.digest('hex'))
 const wantedRaw=createHash('sha256');for await(const bytes of serializeJsonTokens(rawSource()))wantedRaw.update(bytes)
 const raw=await chunks.putRaw(scope,rawSource());assert.equal(raw.sha256,wantedRaw.digest('hex'));assert.ok(raw.bytes>=8*1024**2)
 const job=await catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'0',manifest:{history:true,raw:true,attachments:false}})
 await catalog.stage(scope,job.job,(async function*():AsyncGenerator<RecordInput>{yield {type:'conversation',id:'c',title:'synthetic',raw:raw.id};yield {type:'message',conversation:'c',id:'m',role:'user',timestamp:null,content:body.id,raw:raw.id};yield {type:'conversation-end',id:'c',semantics:'snapshot-retain'};yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}})());await catalog.command(scope,{type:'publish',job:job.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
 const reopened=new ArchiveCatalog(root,{authorize:()=>true,chunks}),textHash=createHash('sha256'),rawHash=createHash('sha256');let cursor:string|undefined,units=0,bytes=0,textPages=0,rawPages=0,last=''
 do{const p=await reopened.query(scope,{type:'text',conversation:'c',message:'m',maxCodeUnits:32767,maxBytes:262144,...(cursor?{cursor}:{})});assert.equal(p.offsetCodeUnits,units);textHash.update(Buffer.from(p.content,'utf16le'));units+=p.content.length;last=p.content.slice(-tail.length);cursor=p.nextCursor??undefined;textPages++;sample()}while(cursor)
 assert.equal(units,body.codeUnits);assert.equal(last,tail);assert.equal(textHash.digest('hex'),body.sha256)
 let rawLast=0
 do{const p=await reopened.query(scope,{type:'raw',conversation:'c',message:'m',maxDataBytes:65535,maxBytes:262144,...(cursor?{cursor}:{})});assert.equal(p.offsetBytes,bytes);const part=Buffer.from(p.data,'base64');rawHash.update(part);bytes+=part.length;rawLast=part.at(-1)!;cursor=p.nextCursor??undefined;rawPages++;sample()}while(cursor)
 assert.equal(bytes,raw.bytes);assert.equal(rawLast,0x22);assert.equal(rawHash.digest('hex'),raw.sha256)
 const read=chunks.readText.bind(chunks);chunks.readText=(s,id,r={})=>{readCalls++;const p=read(s,id,r);readUnits+=p.content.length;sample();return p}
 const searches=[]
 for(const [needle,expected] of [[early,size-3],[pageNeedle,4093],[tail,tailOffset],['no-match',-1]] as const){
  let pages=0,zeroHitPages=0,scannedBytes=0,hits=0,offset:number|undefined,lastOffset=-1
  chunks.readText=(s,id,r={})=>{assert.ok((r.offsetCodeUnits??0)>lastOffset);lastOffset=r.offsetCodeUnits??0;readCalls++;const p=read(s,id,r);readUnits+=p.content.length;sample();return p}
  do{const p=await reopened.query(scope,{type:'search',text:needle,scanBudgetBytes:8191,...(cursor?{cursor}:{})});assert.ok(p.scannedBytes<=8190);assert.ok(p.scannedRecords<=64);scannedBytes+=p.scannedBytes;for(const h of p.items){hits++;offset=h.offsetCodeUnits;assert.equal(h.content,body.id)}if(!p.items.length)zeroHitPages++;cursor=p.nextCursor??undefined;pages++;sample()}while(cursor)
  assert.equal(hits,expected<0?0:1);assert.equal(offset,expected<0?undefined:expected);assert.equal(scannedBytes,2*(expected<0?units:expected+needle.length));searches.push({needleCodeUnits:needle.length,offset:offset??null,pages,zeroHitPages,scannedBytes})
 }
 const maxRssBytes=process.resourceUsage().maxRSS*1024;assert.ok(peakHeap<96*1024**2);assert.ok(maxRssBytes<384*1024**2)
 console.log('SEARCH_SCALE_EVIDENCE',JSON.stringify({textCodeUnits:units,rawBytes:bytes,textPages,rawPages,textSha256:body.sha256,rawSha256:raw.sha256,tailCodeUnits:Array.from({length:tail.length},(_,i)=>tail.charCodeAt(i)),searches,readCalls,readUnits,peakHeapBytes:peakHeap,peakSampledRssBytes:peakRss,maxRssBytes,heapLimitMiB:96,node:process.version,limitation:'synthetic bounded-process observation, not absolute resource or native fidelity proof'}))
}finally{rmSync(root,{recursive:true,force:true})}
