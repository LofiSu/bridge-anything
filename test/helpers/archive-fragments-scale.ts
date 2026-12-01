/** Standalone synthetic acceptance: node --max-old-space-size=96 test/helpers/archive-fragments-scale.ts */
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {ArchiveChunkStore} from '../../src/archive/chunk-store.ts'
import {ArchiveCatalog,type RecordInput} from '../../src/archive/catalog.ts'
import {serializeJsonTokens,type JsonToken} from '../../src/archive/json-stream.ts'
const root=realpathSync(mkdtempSync(join(tmpdir(),'fragment-scale-'))),scope={principal:'owner',project:'scale',source:'synthetic'}
const chunks=new ArchiveChunkStore(root,{authorize:()=>true}),catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks}),pieces=512,textPiece='\ude00'+'x'.repeat(16382)+'\ud83d',rawPiece='中😀\\"\n'.repeat(2731).slice(0,16384)
let peakHeap=0,peakRss=0,textPages=0,rawPages=0
function sample(){const m=process.memoryUsage();peakHeap=Math.max(peakHeap,m.heapUsed);peakRss=Math.max(peakRss,m.rss)}
async function* rawSource():AsyncGenerator<JsonToken>{yield {kind:'string-start'};for(let i=0;i<pieces;i++)yield {kind:'string-chunk',value:rawPiece};yield {kind:'string-end'}}
try{
 const wantedText=createHash('sha256');const text=await chunks.putText(scope,(async function*(){for(let i=0;i<pieces;i++){wantedText.update(Buffer.from(textPiece,'utf16le'));sample();yield textPiece}})())
 assert.equal(text.sha256,wantedText.digest('hex'));assert.equal(text.codeUnits,8*1024**2)
 const wantedRaw=createHash('sha256');for await(const bytes of serializeJsonTokens(rawSource()))wantedRaw.update(bytes)
 const raw=await chunks.putRaw(scope,rawSource());assert.equal(raw.sha256,wantedRaw.digest('hex'));assert.ok(raw.bytes>=8*1024**2)
 const job=await catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'0',manifest:{history:true,raw:true,attachments:false}})
 await catalog.stage(scope,job.job,(async function*():AsyncGenerator<RecordInput>{yield {type:'conversation',id:'c',title:'synthetic',raw:raw.id};yield {type:'message',conversation:'c',id:'m',role:'user',timestamp:null,content:text.id,raw:raw.id};yield {type:'conversation-end',id:'c',semantics:'snapshot-retain'};yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}})())
 await catalog.command(scope,{type:'publish',job:job.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
 const reopened=new ArchiveCatalog(root,{authorize:()=>true,chunks}),actualText=createHash('sha256'),actualRaw=createHash('sha256');let cursor:string|undefined,units=0,bytes=0,textTail='',rawTail=Buffer.alloc(0)
 do{const page=await reopened.query(scope,{type:'text',conversation:'c',message:'m',maxCodeUnits:32767,maxBytes:262144,...(cursor?{cursor}:{})});assert.equal(page.offsetCodeUnits,units);assert.ok(Buffer.byteLength(JSON.stringify(page))<=262144);actualText.update(Buffer.from(page.content,'utf16le'));units+=page.content.length;textTail=page.content.slice(-8);cursor=page.nextCursor??undefined;textPages++;sample()}while(cursor)
 assert.equal(units,text.codeUnits);assert.equal(actualText.digest('hex'),text.sha256);assert.equal(textTail,textPiece.slice(-8))
 do{const page=await reopened.query(scope,{type:'raw',conversation:'c',message:'m',maxDataBytes:65535,maxBytes:262144,...(cursor?{cursor}:{})});assert.equal(page.offsetBytes,bytes);assert.ok(Buffer.byteLength(JSON.stringify(page))<=262144);const part=Buffer.from(page.data,'base64');actualRaw.update(part);bytes+=part.length;rawTail=Buffer.from(part.subarray(-8));cursor=page.nextCursor??undefined;rawPages++;sample()}while(cursor)
 assert.equal(bytes,raw.bytes);assert.equal(actualRaw.digest('hex'),raw.sha256);assert.equal(rawTail.at(-1),0x22)
 assert.ok(peakHeap<96*1024**2);const maxRssBytes=process.resourceUsage().maxRSS*1024;assert.ok(maxRssBytes<384*1024**2)
 console.log('FRAGMENT_SCALE_EVIDENCE',JSON.stringify({textCodeUnits:units,rawBytes:bytes,textPages,rawPages,textSha256:text.sha256,rawSha256:raw.sha256,textTailCodeUnits:Array.from({length:textTail.length},(_,i)=>textTail.charCodeAt(i)),rawTailHex:rawTail.toString('hex'),peakHeapBytes:peakHeap,peakSampledRssBytes:peakRss,maxRssBytes,heapLimitMiB:96,node:process.version,limitation:'synthetic observation; no native-source/absolute resource proof'}))
}finally{rmSync(root,{recursive:true,force:true})}
