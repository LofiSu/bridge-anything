import { createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, chmodSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getHeapStatistics } from 'node:v8'
import { chunkHeaderSnapshot } from '../../src/archive/chunk-store-header.ts'
import { ArchiveChunkStore } from '../../src/archive/chunk-store.ts'
import { parseJsonStream } from '../../src/archive/json-stream.ts'
const root=realpathSync(mkdtempSync(join(tmpdir(),'chunk-memory-'))); chmodSync(root,0o700)
const scope={principal:'test',project:'memory',source:'synthetic'}
const peaks={heapUsed:0,external:0,arrayBuffers:0,rss:0}
function sample(){ const m=process.memoryUsage(); for(const k of Object.keys(peaks) as (keyof typeof peaks)[]) peaks[k]=Math.max(peaks[k],m[k]) }
try {
 const store=new ArchiveChunkStore(root,{authorize:()=>true})
 const block=Buffer.alloc(16384,120), bodyBytes=55*1024**2, expected=createHash('sha256')
 async function* source(){ const q=Buffer.from('"'); expected.update(q);yield q; for(let n=0;n<bodyBytes;n+=block.length){expected.update(block); if(n%(1024**2)===0)sample(); yield block}expected.update(q);yield q }
 const raw=await store.putRaw(scope,parseJsonStream(source()))
 if(raw.bytes!==bodyBytes+2||raw.sha256!==expected.digest('hex'))throw Error('write mismatch')
 const text=await store.putText(scope,(async function*(){for(let n=0;n<6*1024**2;n+=8192){sample();yield 'z'.repeat(8192)}})())
 const databasePath=join(root,createHash('sha256').update(scope.project).digest('hex'),createHash('sha256').update(scope.source).digest('hex'),'v2','chunks.sqlite')
 const probe=chunkHeaderSnapshot(databasePath,()=>{},64*1024**2);let headerProbe:{logicalBytes:number;allocatedBytes:number;headerByteLimit:number}
 try{const s=statSync(probe.path);headerProbe={logicalBytes:s.size,allocatedBytes:s.blocks*512,headerByteLimit:32*4096};if(s.size!==statSync(databasePath).size||s.blocks*512>256*1024)throw Error('header probe allocated body storage')}finally{probe.dispose()}
 const reopened=new ArchiveChunkStore(root,{authorize:()=>true});const actual=createHash('sha256');let offset=0, count=0,tail=0
 do{const r=reopened.readRaw(scope,raw.id,{offsetBytes:offset});actual.update(r.bytes);count+=r.bytes.length;tail=r.bytes.at(-1)!;sample();if(r.nextOffsetBytes===null)break;offset=r.nextOffsetBytes}while(true)
 if(count!==raw.bytes||tail!==34||actual.digest('hex')!==raw.sha256)throw Error('read mismatch')
 const end=reopened.readText(scope,text.id,{offsetCodeUnits:text.codeUnits!-1});if(end.content!=='z')throw Error('text mismatch')
 console.log(JSON.stringify({bodyBytes,aggregateBytes:raw.bytes+text.bytes,count,tail,headerProbe,peaks,heapLimit:getHeapStatistics().heap_size_limit,rawHash:raw.sha256}))
} finally {rmSync(root,{recursive:true,force:true})}
