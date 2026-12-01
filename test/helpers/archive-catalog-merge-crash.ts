import {ArchiveCatalog,type RecordInput} from '../../src/archive/catalog.ts'
import {ArchiveChunkStore} from '../../src/archive/chunk-store.ts'
import {recoveryPhases} from '../../src/archive/catalog-job-codec.ts'
import {DatabaseSync} from 'node:sqlite'
const [root,job,mode,point,content]=process.argv.slice(2) as [string,string,string,string,string]
const scope={principal:'owner',project:'project',source:'source'},catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks:new ArchiveChunkStore(root,{authorize:()=>true})})
const rev=JSON.parse(Buffer.from(job,'base64url').toString()).rev as number,exec=DatabaseSync.prototype.exec
let frozen=false,sawProducer=false
function freeze(){if(frozen)return;frozen=true;process.send?.({point});Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0)}
DatabaseSync.prototype.exec=function(sql:string){
 const check=()=>{try{const j=this.prepare('SELECT state,recovery FROM jobs WHERE rev=?').get(rev);if(!j)return;if(j.state==='recovering')sawProducer=true;if(mode==='resume'&&(!sawProducer||!['recovering','staging'].includes(j.state as string)))return;if(mode==='publish'&&j.state==='published')freeze();const v=JSON.parse(j.recovery as string);if(Array.isArray(v)){const phase=recoveryPhases[v[1]];if(phase===point||(point===phase+'-batch'&&v[4]>0))freeze()}else if(point==='complete'&&j.state==='staging')freeze()}catch{}}
 if(mode==='publish'&&point==='before'&&sql==='COMMIT')check()
 const result=exec.call(this,sql)
 if(sql==='COMMIT'&&(mode!=='publish'||point==='after'))check()
 return result
}
async function* records():AsyncGenerator<RecordInput>{yield{type:'conversation',id:'c',title:'Edited'};yield{type:'message',conversation:'c',id:'new',role:'assistant',timestamp:null,content};yield{type:'conversation-end',id:'c',semantics:'snapshot-retain'};yield{type:'checkpoint',position:'changed',sourceFingerprint:'fp',inventoryComplete:true}}
if(mode==='stage')await catalog.stage(scope,job,records())
else if(mode==='publish')await catalog.command(scope,{type:'publish',job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
else{const r=await catalog.command(scope,{type:'resume-token',job});await catalog.command(scope,{type:'resume',job,token:r.resume!,sourceFingerprint:'fp',adapterVersion:'v1'})}
throw Error('Requested crash point not reached')
