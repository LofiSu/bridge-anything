import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,truncateSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

test('Qwen export resumes and deduplicates inline bytes for offline reads',async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-qwen-')))
 try{
  const source=join(root,'qwen'),chats=join(source,'chats'),archive=join(root,'archive')
  mkdirSync(chats,{recursive:true,mode:0o700})
  mkdirSync(archive,{mode:0o700})
  const bytes=Buffer.from([0,1,2,255])
  const media={inlineData:{mimeType:'image/png',data:bytes.toString('base64')}}
  for(const sessionId of ['a','b']){
   const row={sessionId,uuid:'first',type:'user',payload:{attachmentReferences:sessionId==='a'?[]:[{uri:'file:///outside'}]},message:{parts:[{text:'prompt'},media,media]}}
   writeFileSync(join(chats,sessionId+'.jsonl'),JSON.stringify(row).replace('attachmentReferences',String.raw`attachmentRefe\u0072ences`)+'\n')
  }
  const oversized=join(chats,'z.jsonl')
  writeFileSync(oversized,'')
  truncateSync(oversized,32*1024*1024+1)
  writeFileSync(join(chats,'y.jsonl'),'\n'.repeat(20002))
  const grants={owner:['demo'],outsider:[]}
  const legacy=new ExportService(archive,grants,{qwen:{project:'demo',kind:'qwen-code',root:source}})
  const service=new ExportV2Service(archive,legacy,grants)
  const first=await service.run('owner','demo','qwen',1)
  assert.equal(first.status.state,'paused')
  await assert.rejects(service.run('owner','demo','qwen',1,first.status.job,'A'.repeat(43)),/invalid_token/)
  const final=await service.run('owner','demo','qwen',3,first.status.job,first.status.resume!)
  assert.equal(final.status.state,'published')
  assert.equal(final.status.counts.missing,1)
  assert.equal(final.status.counts.failures,2)
  rmSync(source,{recursive:true})
  const list=await service.query('owner','demo','qwen',{type:'list'})
  const conversation=list.items[0]!.id
  const records=await service.query('owner','demo','qwen',{type:'records',conversation})
  const record=records.items[0]!
  assert.equal(record.attachments.length,1)
  assert.deepEqual(await service.attachmentBytes('owner','demo','qwen',conversation,record.id,0),bytes)
  await assert.rejects(service.attachmentBytes('outsider','demo','qwen',conversation,record.id,0),/forbidden/)
 }finally{rmSync(root,{recursive:true,force:true})}
})
