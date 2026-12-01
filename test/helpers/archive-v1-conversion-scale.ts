import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExportService } from '../../src/archive/export.ts'
import { ExportV2Service } from '../../src/archive/export-v2.ts'

const hash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex')
const root=mkdtempSync(join(tmpdir(),'bridge-v1-scale-')),archive=join(root,'archive'),history=join(root,'history')
mkdirSync(archive,{mode:0o700});chmodSync(archive,0o700);mkdirSync(history)
const grants={owner:['demo']},legacy=new ExportService(archive,grants,{pi:{project:'demo',kind:'pi',root:history}})
const source=legacy.configuredSource('owner','demo','pi').key
const dir=join(archive,hash('demo'),hash(source));mkdirSync(join(archive,hash('demo')),{mode:0o700});mkdirSync(dir,{mode:0o700})
const expected:string[]=[]
{
 const messages=[]
 for(let i=0;i<9;i++){
  const content='x'.repeat(899990)+`TAIL-${i}\uD83D\uDE00`
  expected.push(hash(Buffer.from(content,'utf16le')))
  messages.push({id:`m${i}`,role:'user',timestamp:null,content})
 }
 writeFileSync(join(dir,'archive.json'),JSON.stringify({version:1,project:'demo',source,updatedAt:'2026-12-02',conversations:[{id:'big',title:'big',messages}]}),{mode:0o600})
}
global.gc?.()
const originalHash=hash(readFileSync(join(dir,'archive.json')))
const service=new ExportV2Service(archive,legacy,grants)
let peak=0
const timer=setInterval(()=>{peak=Math.max(peak,process.memoryUsage().heapUsed)},10)
try{
 const result=await service.convert('owner','demo','pi')
 assert.equal(result.status.state,'published');assert.equal(result.status.counts.messages,9)
 const listing=await service.query('owner','demo','pi',{type:'records',conversation:'big'})
 assert.equal(listing.items.length,9)
 let pages=0
 for(let i=0;i<9;i++){
  let cursor:string|undefined,digest=createHash('sha256'),last=''
  do{
   const fragment=await service.query('owner','demo','pi',{type:'text',conversation:'big',message:`m${i}`,cursor,maxCodeUnits:32768})
   digest.update(Buffer.from(fragment.content,'utf16le'));last=fragment.content.slice(-12)
   cursor=fragment.nextCursor??undefined;pages++
  }while(cursor)
  assert.equal(digest.digest('hex'),expected[i]);assert.ok(last.includes(`TAIL-${i}`))
 }
 assert.equal(hash(readFileSync(join(dir,'archive.json'))),originalHash)
 console.log('V1_CONVERSION_SCALE',JSON.stringify({messages:9,codeUnits:9*(899990+`TAIL-0😀`.length),pages,peakHeapBytes:peak,maxRssBytes:process.resourceUsage().maxRSS*1024,archiveBytes:readFileSync(join(dir,'archive.json')).length,heapLimitMiB:96}))
}finally{clearInterval(timer);rmSync(root,{recursive:true,force:true})}
