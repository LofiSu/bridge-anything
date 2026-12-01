import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ExportService } from '../src/archive/export.ts'
import { ExportV2Service } from '../src/archive/export-v2.ts'
import { ArchiveStore } from '../src/archive/store.ts'
const sha=(bytes:string|Uint8Array)=>createHash('sha256').update(bytes).digest('hex')
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'bridge-projection-')),archive=join(root,'archive'),history=join(root,'history')
 mkdirSync(archive,{mode:0o700});chmodSync(archive,0o700);mkdirSync(history)
 const grants:Record<string,string[]>={owner:['demo'],reader:['demo'],outsider:[]}
 const sources={pi:{project:'demo',kind:'pi' as const,root:history}}
 const legacy=new ExportService(archive,grants,sources),source=legacy.configuredSource('owner','demo','pi').key
 const store=new ArchiveStore(archive,grants),v2=new ExportV2Service(archive,legacy,grants)
 return{root,archive,history,grants,source,store,v2,legacy,close:()=>rmSync(root,{recursive:true,force:true})}
}
test('published projection streams exact JSONL, raw and copied media and is owner-idempotent',async()=>{
 const f=fixture()
 try{
  const media=Buffer.from([0,1,2,3,255]),digest=sha(media),content='line\n"quote" <script> 😀 \ud800 end'+'x'.repeat(300_000)
  const attachment={id:'photo',fileName:'x]> &.bin',path:`attachments/${digest}.bin`,size:media.length,sha256:digest}
  f.store.save('owner','demo',f.source,{id:'conv',title:'T <script>\n\n~~~',messages:[{id:'msg',role:'user',timestamp:null,content,raw:{type:'message',api_key:'secret'},attachments:[attachment]}],raw:{type:'conversation',password:'secret'}},{messageSemantics:'snapshot-retain'})
  const mediaDir=join(f.archive,sha('demo'),sha(f.source),'attachments');mkdirSync(mediaDir,{mode:0o700});writeFileSync(join(mediaDir,`${digest}.bin`),media,{mode:0o600})
  const old=readFileSync(join(f.archive,sha('demo'),sha(f.source),'archive.json'))
  const publication=await f.v2.convert('owner','demo','pi')
  assert.equal(publication.status.state,'published')
  const output=await f.v2.project('owner','demo','pi',publication.status.job)
  assert.equal(output.reused,false);assert.equal(output.manifest.version,1);assert.equal(output.manifest.completeness,'partial')
  assert.equal(output.manifest.counts.messages,1);assert.equal(output.manifest.counts.attachments,1);assert.equal(output.manifest.counts.rawRecords,2)
  const line=readFileSync(join(output.path,'messages.jsonl'),'utf8').trim(),item=JSON.parse(line)
  assert.equal(item.content,content);assert.equal(item.conversation,'conv');assert.equal(item.inLatestSource,true)
  assert.deepEqual(readFileSync(join(output.path,item.attachments[0].path)),media)
  assert.equal(item.attachments[0].sha256,digest)
  assert.equal(JSON.parse(readFileSync(join(output.path,item.rawPath),'utf8')).api_key,'[REDACTED]')
  const markdown=readFileSync(join(output.path,'index.md'),'utf8')
  assert.ok(markdown.includes('## T &lt;script&gt; \\~\\~\\~\n'));assert.doesNotMatch(markdown,/\n~~~\n/);assert.doesNotMatch(markdown,/<script>/);assert.match(markdown,/\\ud800/)
  for(const [name,entry] of Object.entries(output.manifest.files))assert.equal(sha(readFileSync(join(output.path,name))),entry.sha256)
  assert.deepEqual(readFileSync(join(f.archive,sha('demo'),sha(f.source),'archive.json')),old)
  const reopened=new ExportV2Service(f.archive,f.legacy,f.grants)
  const repeat=await reopened.project('owner','demo','pi',publication.status.job)
  assert.equal(repeat.reused,true);assert.equal(repeat.path,output.path)
  const controller=new AbortController()
  let eventLoopAdvanced=false
  const cancelled=reopened.project('owner','demo','pi',publication.status.job,controller.signal)
  setImmediate(()=>{eventLoopAdvanced=true;controller.abort()})
  await assert.rejects(cancelled,/abort|cancel/i)
  assert.equal(eventLoopAdvanced,true)
  const manifestPath=join(output.path,'manifest.json')
  const originalManifest=readFileSync(manifestPath,'utf8')
  const forged=JSON.parse(originalManifest)
  forged.completeness='complete';forged.counts.messages=123456
  writeFileSync(manifestPath,JSON.stringify(forged)+'\n')
  await assert.rejects(reopened.project('owner','demo','pi',publication.status.job),/unsafe archive projection/)
  writeFileSync(manifestPath,originalManifest)
  writeFileSync(join(output.path,'index.md'),'tampered')
  await assert.rejects(reopened.project('owner','demo','pi',publication.status.job),/unsafe archive projection/)
  await assert.rejects(reopened.project('reader','demo','pi',publication.status.job),/job_not_found/)
  f.grants.owner=[]
  await assert.rejects(reopened.project('owner','demo','pi',publication.status.job),/forbidden/)
  assert.equal(statSync(output.path).isDirectory(),true)
 }finally{f.close()}
})
