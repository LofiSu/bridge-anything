import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

const root=()=>mkdtempSync(join(tmpdir(),'bridge-cline-'))
function setup(kind:'cline-sdk'|'cline-classic'){
 const base=root(),archive=join(base,'archive'),history=join(base,'history');mkdirSync(archive,{mode:0o700});mkdirSync(history,{mode:0o700})
 const grants={owner:['demo'],reader:['demo'],outsider:[]};const legacy=new ExportService(archive,grants,{cline:{project:'demo',kind,root:history}})
 return {base,archive,history,grants,legacy,v2:new ExportV2Service(archive,legacy,grants)}
}
const hash=(v:Uint8Array)=>createHash('sha256').update(v).digest('hex')
test('SDK manifest and ordered blocks export with embedded bytes, raw, offline queries and current grants',async()=>{
 const f=setup('cline-sdk'),sid='session-native-1',dir=join(f.history,sid);mkdirSync(dir)
 const image=Buffer.from([137,80,78,71,13,10,26,10]);const messages=[
  {id:'m1',role:'user',ts:1000,content:[{type:'text',text:'hello'}, {type:'image',mediaType:'image/png',data:image.toString('base64')},{type:'file',path:'/untrusted/notes.txt',content:'file bytes'}]},
  {id:'m2',role:'assistant',ts:1000,content:[{type:'tool_use',id:'call-1',name:'read_file',input:{path:'/x'}},{type:'tool_result',tool_use_id:'call-1',content:'done'}]},
 ]
 writeFileSync(join(dir,`${sid}.json`),JSON.stringify({version:1,session_id:sid,messages_path:'/untrusted/no-read',metadata:{title:'Cline SDK'}}))
 writeFileSync(join(dir,`${sid}.messages.json`),JSON.stringify({version:1,sessionId:sid,agent:'agent-unique-marker',system_prompt:'system-unique-marker',messages}))
 writeFileSync(join(dir,`${sid}.compaction.json`),JSON.stringify({version:1,sessionId:sid,messages:[{role:'user',content:'summary'}]}))
 const result=await f.v2.run('owner','demo','cline');assert.equal(result.status.state,'published');assert.equal(result.status.completeness,'complete')
 const listed=await f.v2.query('reader','demo','cline',{type:'list'});assert.equal(listed.items[0]?.id,sid);assert.equal(listed.items[0]?.title,'Cline SDK')
 const records=await f.v2.query('reader','demo','cline',{type:'records',conversation:sid});assert.deepEqual(records.items.map(x=>x.id),['m1','m2']);assert.equal(records.items[0]?.attachments.length,2)
 assert.equal(records.items[0]?.attachments[0]?.sha256,hash(image));assert.equal(records.items[0]?.attachments[1]?.sha256,hash(Buffer.from('file bytes')))
 const text=await f.v2.query('reader','demo','cline',{type:'text',conversation:sid,message:'m1'});assert.equal(text.content,'hello')
 const raw=await f.v2.query('reader','demo','cline',{type:'raw',conversation:sid,message:'m2'});assert.match(Buffer.from(raw.data,'base64').toString(),/tool_use/)
 const container=await f.v2.query('reader','demo','cline',{type:'raw',conversation:sid});assert.match(Buffer.from(container.data,'base64').toString(),/agent-unique-marker/)
 assert.ok(f.v2.attachments.verify({principal:'reader',project:'demo',source:f.legacy.configuredSource('reader','demo','cline').key},records.items[0]!.attachments[0]!))
 assert.rejects(f.v2.query('outsider','demo','cline',{type:'list'}),/forbidden/)
 const reopened=new ExportV2Service(f.archive,f.legacy,f.grants);assert.equal((await reopened.query('reader','demo','cline',{type:'list'})).items[0]?.id,sid)
 assert.equal(readFileSync(join(dir,`${sid}.json`),'utf8').includes('/untrusted/no-read'),true)
})
test('classic UI and API histories stay separate with index metadata and reference-only files',async()=>{
 const f=setup('cline-classic');mkdirSync(join(f.history,'tasks'));mkdirSync(join(f.history,'tasks','task-1'));mkdirSync(join(f.history,'state'))
 writeFileSync(join(f.history,'state','taskHistory.json'),JSON.stringify([{id:'task-1',task:'Classic task',ts:1234}]))
 writeFileSync(join(f.history,'tasks','task-1','ui_messages.json'),JSON.stringify([{ts:1000,type:'ask',ask:'followup',text:'question',files:['/outside/secret']},{ts:1000,type:'say',say:'text',text:'answer'}]))
 writeFileSync(join(f.history,'tasks','task-1','api_conversation_history.json'),JSON.stringify([{role:'assistant',content:[{type:'tool_use',id:'t1'}]}]))
 const result=await f.v2.run('owner','demo','cline');assert.equal(result.status.state,'published');assert.equal(result.status.completeness,'partial')
 const listed=await f.v2.query('owner','demo','cline',{type:'list'});assert.equal(listed.items[0]?.title,'Classic task')
 const records=await f.v2.query('owner','demo','cline',{type:'records',conversation:'task-1'});assert.deepEqual(records.items.map(x=>x.id),['ui:0','ui:1']);assert.equal(records.items[0]?.role,'ask:followup')
 const facts=await f.v2.query('owner','demo','cline',{type:'facts',job:result.status.job,kind:'missing'});assert.equal(facts.items[0]?.code,'cline_embedded_media_unavailable')
 const raw=await f.v2.query('owner','demo','cline',{type:'raw',conversation:'task-1'});assert.match(Buffer.from(raw.data,'base64').toString(),/apiConversationHistory/)
})
test('two SDK sessions checkpoint and resume without duplication; malformed source is a failure fact',async()=>{
 const f=setup('cline-sdk');for(const [id,valid] of [['a',true],['b',false]] as const){const dir=join(f.history,id);mkdirSync(dir);writeFileSync(join(dir,`${id}.json`),JSON.stringify({version:1,session_id:id}));writeFileSync(join(dir,`${id}.messages.json`),valid?JSON.stringify({version:1,sessionId:id,messages:[{id:'m',role:'user',content:'ok'}]}):'{invalid')}
 const first=await f.v2.run('owner','demo','cline',1);assert.equal(first.nextPosition,1);assert.equal(first.status.state,'paused')
 const second=await f.v2.run('owner','demo','cline',1,first.status.job,first.status.resume!);assert.equal(second.status.state,'published');assert.equal(second.status.completeness,'partial')
 const listed=await f.v2.query('reader','demo','cline',{type:'list'});assert.deepEqual(listed.items.map(x=>x.id),['a'])
 const facts=await f.v2.query('owner','demo','cline',{type:'facts',job:second.status.job,kind:'failure'});assert.equal(facts.items[0]?.code,'invalid_cline_record')
})
test('invalid role fails its session while malformed media retains transcript and reports missing attachment',async()=>{
 const f=setup('cline-sdk')
 for(const [sid,message] of [['bad-role',{id:'m',role:'alien',content:'text'}],['bad-image',{id:'m',role:'user',content:[{type:'text',text:'valuable transcript'},{type:'image',mediaType:'image/png',data:'%%%'}]}]] as const){
  const dir=join(f.history,sid);mkdirSync(dir)
  writeFileSync(join(dir,`${sid}.json`),JSON.stringify({version:1,session_id:sid}))
  writeFileSync(join(dir,`${sid}.messages.json`),JSON.stringify({version:1,sessionId:sid,messages:[message]}))
 }
 const result=await f.v2.run('owner','demo','cline',10)
 assert.equal(result.status.completeness,'partial')
 assert.deepEqual((await f.v2.query('owner','demo','cline',{type:'list'})).items.map(x=>x.id),['bad-image'])
 assert.equal((await f.v2.query('owner','demo','cline',{type:'text',conversation:'bad-image',message:'m'})).content,'valuable transcript')
 const facts=await f.v2.query('owner','demo','cline',{type:'facts',job:result.status.job,kind:'failure'})
 assert.equal(facts.items.length,1)
 assert.ok(facts.items.every(fact=>fact.code==='invalid_cline_record'))
 assert.equal((await f.v2.query('owner','demo','cline',{type:'facts',job:result.status.job,kind:'missing'})).items.length,1)
})
test('classic history index without task files is an explicit partial export',async()=>{
 const f=setup('cline-classic');mkdirSync(join(f.history,'tasks'));mkdirSync(join(f.history,'state'))
 writeFileSync(join(f.history,'state','taskHistory.json'),JSON.stringify([{id:'index-only',task:'Known history'}]))
 const result=await f.v2.run('owner','demo','cline')
 assert.equal(result.status.completeness,'partial')
 const facts=await f.v2.query('owner','demo','cline',{type:'facts',job:result.status.job,kind:'failure'})
 assert.ok(facts.items.some(x=>x.record==='index-only'))
})
test('resume refuses a changed source inventory',async()=>{
 const f=setup('cline-sdk')
 for(const sid of ['a','b']){const dir=join(f.history,sid);mkdirSync(dir);writeFileSync(join(dir,`${sid}.json`),JSON.stringify({version:1,session_id:sid}));writeFileSync(join(dir,`${sid}.messages.json`),JSON.stringify({version:1,sessionId:sid,messages:[{id:'m',role:'user',content:'before'}]}))}
 const first=await f.v2.run('owner','demo','cline',1)
 writeFileSync(join(f.history,'b','b.messages.json'),JSON.stringify({version:1,sessionId:'b',messages:[{id:'m',role:'user',content:'after'}]}))
 await assert.rejects(f.v2.run('owner','demo','cline',1,first.status.job,first.status.resume!),/fingerprint|source/i)
})
test('lossy native numeric metadata produces partial failure instead of rewritten complete raw',async()=>{
 for(const kind of ['cline-sdk','cline-classic'] as const){
  for(const numeric of ['1e400','1e-400','9007199254740993','-0']){
  const f=setup(kind),sid='numeric-raw'
  if(kind==='cline-sdk'){
   const dir=join(f.history,sid);mkdirSync(dir)
   writeFileSync(join(dir,`${sid}.json`),JSON.stringify({version:1,session_id:sid}))
   writeFileSync(join(dir,`${sid}.messages.json`),`{"version":1,"sessionId":"${sid}","agent":{"counter":${numeric}},"messages":[{"id":"m","role":"user","content":"hello","metadata":{"counter":${numeric}}]}`)
  }else{
   const dir=join(f.history,'tasks',sid);mkdirSync(dir,{recursive:true})
   writeFileSync(join(dir,'ui_messages.json'),`[{"ts":1000,"type":"say","say":"text","text":"hello","metadata":{"counter":${numeric}}}]`)
  }
  const result=await f.v2.run('owner','demo','cline')
  assert.equal(result.status.completeness,'partial')
  assert.deepEqual((await f.v2.query('owner','demo','cline',{type:'list'})).items,[])
  assert.equal((await f.v2.query('owner','demo','cline',{type:'facts',job:result.status.job,kind:'failure'})).items.length,1)
  }
 }
})
test('ordinary finite native numbers and numeric strings remain publishable',async()=>{
 const f=setup('cline-sdk'),sid='numeric-valid',dir=join(f.history,sid);mkdirSync(dir)
 writeFileSync(join(dir,`${sid}.json`),JSON.stringify({version:1,session_id:sid}))
 writeFileSync(join(dir,`${sid}.messages.json`),`{"version":1,"sessionId":"${sid}","agent":{"counter":1e20,"zero":0,"label":"1e-400"},"messages":[{"id":"m","role":"user","content":"hello","metadata":{"counter":0.125}}]}`)
 const result=await f.v2.run('owner','demo','cline')
 assert.equal(result.status.completeness,'complete')
 const raw=await f.v2.query('owner','demo','cline',{type:'raw',conversation:sid})
 assert.match(Buffer.from(raw.data,'base64').toString(),/100000000000000000000/)
})
test('Gemini and Cline sources coexist in one v2 catalog',async()=>{
 const f=setup('cline-sdk'),gemini=join(realpathSync(f.base),'gemini');mkdirSync(gemini)
 const sid='cline-one',dir=join(f.history,sid);mkdirSync(dir)
 writeFileSync(join(dir,`${sid}.json`),JSON.stringify({version:1,session_id:sid}))
 writeFileSync(join(dir,`${sid}.messages.json`),JSON.stringify({version:1,sessionId:sid,messages:[{id:'m',role:'user',content:'cline'}]}))
 writeFileSync(join(gemini,'session-2026-01-01T00-00-12345678.jsonl'),[JSON.stringify({sessionId:'gemini-one',projectHash:'hash'}),JSON.stringify({id:'u',type:'user',content:'gemini'})].join('\n')+'\n')
 const legacy=new ExportService(f.archive,f.grants,{cline:{project:'demo',kind:'cline-sdk',root:f.history},gemini:{project:'demo',kind:'gemini-cli',root:gemini}})
 const v2=new ExportV2Service(f.archive,legacy,f.grants)
 assert.deepEqual(v2.sources('owner','demo').sources.map(x=>x.kind),['cline-sdk','gemini-cli'])
 assert.equal((await v2.run('owner','demo','cline')).status.state,'published')
 assert.equal((await v2.run('owner','demo','gemini')).status.state,'published')
 assert.equal((await v2.query('owner','demo','cline',{type:'list'})).items.length,1)
 assert.equal((await v2.query('owner','demo','gemini',{type:'list'})).items.length,1)
})
