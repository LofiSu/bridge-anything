import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ExportService } from '../src/archive/export.ts'
import { ArchiveStore } from '../src/archive/store.ts'
const run=promisify(execFile),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
test('explicit versioned conversion is callable from CLI and remains separate from legacy tools',async()=>{
 const root=mkdtempSync(join(tmpdir(),'bridge-conversion-cli-')),archive=join(root,'archive'),history=join(root,'history'),config=join(root,'bridge.json')
 mkdirSync(archive,{mode:0o700});chmodSync(archive,0o700);mkdirSync(history)
 const grants={owner:['demo'],reader:['demo']},sources={pi:{project:'demo',kind:'pi' as const,root:history}}
 const legacy=new ExportService(archive,grants,sources),key=legacy.configuredSource('owner','demo','pi').key
 const store=new ArchiveStore(archive,grants)
 const call=async(principal:string,name:string,args:object)=>JSON.parse((await run(process.execPath,[cli,'call',config,principal,name,JSON.stringify(args)],{timeout:20000})).stdout)
 try{
  writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants,archive:{root:'archive',sources:{pi:{project:'demo',kind:'pi',root:'history'}}}}))
  store.save('owner','demo',key,{id:'c',title:'v1',messages:[{id:'m',role:'user',timestamp:null,content:'legacy needle'}]})
  const old=await call('owner','archive_list',{project:'demo',source:'pi'})
  const converted=await call('owner','export_v2_convert',{project:'demo',source:'pi'})
  assert.equal(converted.status.state,'published');assert.equal(converted.status.completeness,'partial')
  assert.equal(converted.provenance,'v1-parsed-json')
  assert.deepEqual(await call('owner','archive_list',{project:'demo',source:'pi'}),old)
  const current=await call('reader','archive_v2_list',{project:'demo',source:'pi'})
  assert.equal(current.items[0].id,'c')
  const records=await call('reader','archive_v2_records',{project:'demo',source:'pi',conversation:'c'})
  assert.equal(records.items[0].inLatestSource,undefined)
  await assert.rejects(call('reader','export_v2_convert',{project:'demo',source:'pi'}),/already published/)
 }finally{rmSync(root,{recursive:true,force:true})}
})
