import { ArchiveCatalog, type RecordInput } from '../../src/archive/catalog.ts'
import { ArchiveChunkStore } from '../../src/archive/chunk-store.ts'
import { DatabaseSync } from 'node:sqlite'
const [path,job,mode,point,content]=process.argv.slice(2) as [string,string,string,string,string]
const scope={principal:'owner',project:'project',source:'source'}
const catalog=new ArchiveCatalog(path,{authorize:()=>true,chunks:new ArchiveChunkStore(path,{authorize:()=>true})})
if(mode==='cancel'){console.log(JSON.stringify(await catalog.command(scope,{type:'cancel',job})));process.exit(0)}
const targetRev=JSON.parse(Buffer.from(job,'base64url').toString()).rev as number
const exec=DatabaseSync.prototype.exec
let frozen=false,sawMessagePhase=false
function freeze(){if(frozen)return;frozen=true;process.send?.({point});Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0)}
DatabaseSync.prototype.exec=function(sql:string){
 if(mode==='publish'&&sql==='COMMIT'&&point==='before'){
  try{const j=this.prepare('SELECT state FROM jobs WHERE rev=(SELECT revision FROM head)').get();if(j?.state==='published')freeze()}catch{}
 }
 const result=exec.call(this,sql)
 if(sql==='COMMIT'){
  try{
   const row=this.prepare('SELECT state,checkpoint,recovery,counts FROM jobs WHERE rev=?').get(targetRev)
   if(row){
    if(mode==='publish'&&point==='after'&&row.state==='published')freeze()
    if(mode==='stage'){
     const storedCounts=JSON.parse(row.counts as string);const counts=Array.isArray(storedCounts)?{conversations:storedCounts[1],messages:storedCounts[2],failures:storedCounts[3],missing:storedCounts[4]}:storedCounts
     if(point==='conversation'&&counts.conversations===1)freeze()
     if(point==='message'&&counts.messages===1)freeze()
     if(point==='end'&&this.prepare("SELECT id FROM conversations WHERE state='complete' LIMIT 1").get())freeze()
     if(point==='fact'&&counts.failures===1)freeze()
     if(point==='checkpoint'&&row.checkpoint===1)freeze()
    }
    if(mode==='resume'&&row.state==='recovering'){
     const packed=JSON.parse(row.recovery as string);const recovery=Array.isArray(packed)?{phase:['scan','messages','facts'][packed[1]],ordinal:packed[2],kind:packed[3]===0?'failure':'missing'}:packed
     const deleteBatch=sawMessagePhase&&recovery?.phase==='messages';if(recovery?.phase==='messages')sawMessagePhase=true
     if(recovery&&(recovery.phase===point||(point==='scan-window'&&recovery.phase==='scan'&&recovery.ordinal>0)||(point==='delete-batch'&&deleteBatch)||(point==='facts-last'&&recovery.phase==='facts'&&recovery.kind==='missing')))freeze()
     if(point==='complete'&&recovery===null)freeze()
    }
    if(mode==='resume'&&point==='complete'&&row.state==='staging')freeze()
   }
  }catch{}
 }
 return result
}
async function* records():AsyncGenerator<RecordInput>{
 yield {type:'conversation',id:'c',title:'Chat'}
 yield {type:'message',conversation:'c',id:'m',role:'user',timestamp:null,content}
 yield {type:'conversation-end',id:'c',semantics:'snapshot-retain'}
 yield {type:'failure',code:'source_error',record:'record'}
 yield {type:'checkpoint',position:'after',sourceFingerprint:'fp',inventoryComplete:true}
}
if(mode==='stage')await catalog.stage(scope,job,records())
else if(mode==='resume'){
 const receipt=await catalog.command(scope,{type:'resume-token',job})
 await catalog.command(scope,{type:'resume',job,token:receipt.resume!,sourceFingerprint:'fp',adapterVersion:'v1'})
}else await catalog.command(scope,{type:'publish',job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
throw Error('Requested crash point not reached')
