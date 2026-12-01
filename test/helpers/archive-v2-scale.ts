import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExportService } from '../../src/archive/export.ts'
import { ExportV2Service } from '../../src/archive/export-v2.ts'

const root=mkdtempSync(join(tmpdir(),'bridge-v2-scale-')),archive=join(root,'archive'),history=join(root,'history')
mkdirSync(archive,{mode:0o700});chmodSync(archive,0o700);mkdirSync(history)
const text='A'.repeat(900000)+'TAIL'
const expected=createHash('sha256').update(Buffer.from(text,'utf16le')).digest('hex')
writeFileSync(join(history,'big.jsonl'),[
 {type:'session',version:3,id:'big'},
 {type:'message',id:'m',message:{role:'user',content:text}},
].map(x=>JSON.stringify(x)).join('\n')+'\n')
const grants={owner:['p']},legacy=new ExportService(archive,grants,{pi:{project:'p',kind:'pi',root:history}})
const service=new ExportV2Service(archive,legacy,grants)
let peak=0
const sample=()=>{peak=Math.max(peak,process.memoryUsage().heapUsed)}
try{
 sample()
 const published=await service.run('owner','p','pi',1);sample()
 assert.equal(published.status.state,'published')
 const list=await service.query('owner','p','pi',{type:'list'})
 const conversation=list.items[0]!.id
 const records=await service.query('owner','p','pi',{type:'records',conversation})
 const message=records.items[0]!.id
 let cursor:string|undefined,offset=0,pages=0
 const digest=createHash('sha256')
 do{
  const page=await service.query('owner','p','pi',{type:'text',conversation,message,cursor,maxCodeUnits:16384})
  assert.equal(page.offsetCodeUnits,offset);offset+=page.content.length;pages++
  digest.update(Buffer.from(page.content,'utf16le'));cursor=page.nextCursor??undefined;sample()
 }while(cursor)
 assert.equal(offset,text.length);assert.equal(digest.digest('hex'),expected)
 let searchCursor:string|undefined,hit:number|undefined,searchPages=0
 do{
  const search=await service.query('owner','p','pi',{type:'search',text:'TAIL',scanBudgetBytes:1048576,cursor:searchCursor})
  hit=search.items[0]?.offsetCodeUnits??hit;searchCursor=search.nextCursor??undefined;searchPages++;sample()
 }while(searchCursor)
 assert.equal(hit,900000)
 console.log('V2_PI_SCALE_EVIDENCE',JSON.stringify({textCodeUnits:text.length,textPages:pages,searchPages,textSha256:expected,peakHeapBytes:peak,maxRssBytes:process.resourceUsage().maxRSS*1024,heapLimitMiB:96,scope:'one 900 KiB synthetic Pi JSONL file; normalized semantic raw and no attachment bytes'}))
}finally{rmSync(root,{recursive:true,force:true})}
