import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ExportService } from '../src/archive/export.ts'
import { ExportV2Service } from '../src/archive/export-v2.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'bridge-v2-service-'))
  const archive = join(root, 'archive'), history = join(root, 'history')
  mkdirSync(archive, {mode:0o700});chmodSync(archive,0o700);mkdirSync(history)
  const grants:Record<string,string[]>={owner:['demo'],reader:['demo'],outsider:[]}
  const sources={pi:{project:'demo',kind:'pi' as const,root:history}}
  const v1=new ExportService(archive,grants,sources)
  const v2=new ExportV2Service(archive,v1,grants)
  const session=(name:string,text:string)=>writeFileSync(join(history,`${name}.jsonl`),[
    {type:'session',version:3,id:name},
    {type:'message',id:`${name}-m`,timestamp:'2026-12-01T00:00:00Z',message:{role:'user',content:text}},
  ].map(x=>JSON.stringify(x)).join('\n')+'\n')
  return {root,archive,history,grants,v1,v2,session,close:()=>rmSync(root,{recursive:true,force:true})}
}
test('versioned Pi export checkpoints, resumes, publishes partial raw history and stays offline without altering v1',async()=>{
 const f=fixture()
 try{
  f.session('a','one needle');f.session('b','two needle')
  const old=f.v1.run('owner','demo','pi',1)
  assert.equal(old.exported.length,1)
  assert.equal(f.v1.list('owner','demo','pi').conversations.length,1)
  const first=await f.v2.run('owner','demo','pi',1)
  assert.equal(first.status.state,'paused');assert.equal(first.nextPosition,1);assert.ok(first.status.resume)
  const firstList=await f.v2.query('owner','demo','pi',{type:'list'})
  assert.equal(firstList.revision,null)
  const second=await f.v2.run('owner','demo','pi',1,first.status.job,first.status.resume!)
  assert.equal(second.status.state,'published');assert.equal(second.status.completeness,'partial')
  assert.equal(second.status.counts.conversations,2);assert.equal(second.status.counts.messages,2)
  const list=await f.v2.query('reader','demo','pi',{type:'list',limit:1})
  assert.equal(list.items.length,1);assert.ok(list.nextCursor)
  const next=await f.v2.query('reader','demo','pi',{type:'list',limit:1,cursor:list.nextCursor!})
  assert.equal(next.items.length,1);assert.equal(next.nextCursor,null)
  const id=list.items[0]!.id
  const records=await f.v2.query('reader','demo','pi',{type:'records',conversation:id})
  assert.equal(records.items.length,1);assert.equal(records.items[0]!.inLatestSource,true)
  const message=records.items[0]!.id
  const fragment=await f.v2.query('reader','demo','pi',{type:'text',conversation:id,message,maxCodeUnits:3})
  assert.equal(fragment.content,'one');assert.ok(fragment.nextCursor)
  const raw=await f.v2.query('reader','demo','pi',{type:'raw',conversation:id,message})
  assert.equal(raw.encoding,'base64');assert.match(Buffer.from(raw.data,'base64').toString(),/"type":"message"/)
  const hits=await f.v2.query('reader','demo','pi',{type:'search',text:'needle',scanBudgetBytes:6})
  assert.ok(hits.nextCursor);assert.equal(hits.items.length,0)
  await assert.rejects(f.v2.query('reader','demo','pi',{type:'status',job:first.status.job}),/job_not_found/)
  const facts=await f.v2.query('owner','demo','pi',{type:'facts',job:first.status.job,kind:'missing'})
  assert.equal(facts.items[0]?.capability,'attachments')
  assert.equal(f.v1.list('owner','demo','pi').conversations.length,1)
  rmSync(f.history,{recursive:true})
  assert.equal((await f.v2.query('owner','demo','pi',{type:'list'})).items.length,2)
  f.grants.reader=[]
  await assert.rejects(f.v2.query('reader','demo','pi',{type:'list'}),/forbidden/)
 } finally {f.close()}
})

test('v2 refuses changed source checkpoint and publishes invalid records as explicit failures',async()=>{
 const f=fixture()
 try{
  f.session('a','first');f.session('b','second')
  const first=await f.v2.run('owner','demo','pi',1)
  f.session('b','changed')
  await assert.rejects(f.v2.run('owner','demo','pi',1,first.status.job,first.status.resume!),/source_conflict/)
  const status=await f.v2.query('owner','demo','pi',{type:'status',job:first.status.job})
  assert.notEqual(status.state,'published')
 }finally{f.close()}
})
test('v2 reports malformed Pi records and rejects over-limit inventory before creating a job',async()=>{
 const f=fixture()
 try{
  writeFileSync(join(f.history,'bad.jsonl'),'{"secret":"do not reveal"')
  const result=await f.v2.run('owner','demo','pi',1)
  assert.equal(result.status.state,'published');assert.equal(result.status.completeness,'partial')
  assert.equal(result.status.counts.failures,1)
  const facts=await f.v2.query('owner','demo','pi',{type:'facts',job:result.status.job,kind:'failure'})
  assert.equal(facts.items[0]?.code,'invalid_pi_source')
  assert.doesNotMatch(JSON.stringify(facts),/do not reveal/)
  writeFileSync(join(f.history,'large.jsonl'),'x'.repeat(1024*1024+1))
  await assert.rejects(f.v2.run('owner','demo','pi'),/source inventory unavailable or unsafe/)
 }finally{f.close()}
})

test('v2 owner control, current grants and source profiles remain isolated',async()=>{
 const f=fixture()
 try{
  f.session('a','one');f.session('b','two')
  const first=await f.v2.run('owner','demo','pi',1)
  await assert.rejects(f.v2.control('reader','demo','pi','cancel',first.status.job),/job_not_found/)
  f.grants.owner=[]
  await assert.rejects(f.v2.run('owner','demo','pi',1,first.status.job,first.status.resume!),/forbidden/)
  f.grants.owner=['demo']
  const renewed=await f.v2.control('owner','demo','pi','resume-token',first.status.job)
  assert.ok(renewed.resume)
  const done=await f.v2.run('owner','demo','pi',1,first.status.job,renewed.resume!)
  assert.equal(done.status.state,'published')
  const other=join(f.root,'other');mkdirSync(other)
  const legacy=new ExportService(f.archive,f.grants,{pi:{project:'demo',kind:'pi',root:other}})
  const separate=new ExportV2Service(f.archive,legacy,f.grants)
  const empty=await separate.query('owner','demo','pi',{type:'list'})
  assert.equal(empty.revision,null);assert.equal(empty.items.length,0)
 }finally{f.close()}
})

test('v2 rejects an unsupported deep raw record as a file fact before staging metadata',async()=>{
 const f=fixture()
 try{
  let nested:unknown='leaf'
  for(let i=0;i<140;i++)nested=[nested]
  writeFileSync(join(f.history,'deep.jsonl'),[
   {type:'session',version:3,id:'deep'},
   {type:'message',id:'m',message:{role:'user',content:'text'},extra:nested},
  ].map(x=>JSON.stringify(x)).join('\n')+'\n')
  const result=await f.v2.run('owner','demo','pi')
  assert.equal(result.status.state,'published');assert.equal(result.status.completeness,'partial')
  assert.equal(result.status.counts.conversations,0);assert.equal(result.status.counts.failures,1)
  const facts=await f.v2.query('owner','demo','pi',{type:'facts',job:result.status.job,kind:'failure'})
  assert.equal(facts.items[0]?.code,'invalid_pi_raw')
 }finally{f.close()}
})

test('v2 records invalid UTF-8 Pi bytes as a failure instead of publishing replacement text',async()=>{
 const f=fixture()
 try{
  const prefix=Buffer.from('{"type":"session","version":3,"id":"bad"}\n{"type":"message","id":"m","message":{"role":"user","content":"')
  const suffix=Buffer.from('"}}\n')
  writeFileSync(join(f.history,'bad.jsonl'),Buffer.concat([prefix,Buffer.from([0xff]),suffix]))
  const result=await f.v2.run('owner','demo','pi')
  assert.equal(result.status.state,'published');assert.equal(result.status.completeness,'partial')
  assert.equal(result.status.counts.conversations,0);assert.equal(result.status.counts.failures,1)
  const facts=await f.v2.query('owner','demo','pi',{type:'facts',job:result.status.job,kind:'failure'})
  assert.equal(facts.items[0]?.code,'invalid_pi_source')
 }finally{f.close()}
})

test('v2 resumes after a grant revoked during a producer has ended and grant returns',async()=>{
 const f=fixture()
 try{
  f.session('a','first');f.session('b','second')
  const first=await f.v2.run('owner','demo','pi',1)
  const putText=f.v2.chunks.putText.bind(f.v2.chunks)
  let revoked=false
  f.v2.chunks.putText=async(...args)=>{
   const ref=await putText(...args)
   if(!revoked){revoked=true;f.grants.owner=[]}
   return ref
  }
  await assert.rejects(f.v2.run('owner','demo','pi',1,first.status.job,first.status.resume!),/forbidden|storage_failed/)
  assert.equal(revoked,true)
  f.grants.owner=['demo']
  const status=await f.v2.query('owner','demo','pi',{type:'status',job:first.status.job})
  assert.equal(status.leaseActive,true)
  const token=await f.v2.control('owner','demo','pi','resume-token',first.status.job)
  await assert.rejects(f.v2.run('owner','demo','pi',1,first.status.job,'A'.repeat(43)),/write_conflict|invalid_token/)
  assert.equal((await f.v2.query('owner','demo','pi',{type:'status',job:first.status.job})).leaseActive,true)
  const resumed=await f.v2.run('owner','demo','pi',1,first.status.job,token.resume!)
  assert.equal(resumed.status.state,'published')
  assert.equal(resumed.status.counts.messages,2)
  assert.equal((await f.v2.query('owner','demo','pi',{type:'list'})).items.length,2)
 }finally{f.close()}
})

test('v2 cancel settles a revoked producer lease after the grant returns',async()=>{
 const f=fixture()
 try{
  f.session('a','first');f.session('b','second')
  const first=await f.v2.run('owner','demo','pi',1)
  const putText=f.v2.chunks.putText.bind(f.v2.chunks)
  let revoked=false
  f.v2.chunks.putText=async(...args)=>{
   const ref=await putText(...args)
   if(!revoked){revoked=true;f.grants.owner=[]}
   return ref
  }
  await assert.rejects(f.v2.run('owner','demo','pi',1,first.status.job,first.status.resume!),/forbidden|storage_failed/)
  f.grants.owner=['demo']
  assert.equal((await f.v2.query('owner','demo','pi',{type:'status',job:first.status.job})).leaseActive,true)
  const cancelled=await f.v2.control('owner','demo','pi','cancel',first.status.job)
  assert.equal(cancelled.state,'cancelled')
  assert.equal(cancelled.leaseActive,false)
  assert.equal((await f.v2.query('owner','demo','pi',{type:'status',job:first.status.job})).state,'cancelled')
  await assert.rejects(f.v2.run('owner','demo','pi',1,first.status.job,first.status.resume!),/invalid_token/)
 }finally{f.close()}
})
