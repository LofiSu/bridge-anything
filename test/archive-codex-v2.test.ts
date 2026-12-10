import {createHash} from 'node:crypto'
import {appendFileSync,mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,truncateSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,it} from 'node:test'
import assert from 'node:assert/strict'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'
import {codexInventory} from '../src/archive/catalog-codex-producer.ts'

const roots:string[]=[]
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'codex-v2-')));roots.push(root)
 const day=join(root,'2026','12','07');mkdirSync(day,{recursive:true,mode:0o700})
 const path=join(day,'rollout-2026-12-07T00:00:00-11111111-1111-4111-8111-111111111111.jsonl')
 const image=Buffer.from('inline image bytes'),audio=Buffer.from('inline audio bytes')
 const rows=[
  {timestamp:'2026-12-07T00:00:00Z',type:'session_meta',payload:{id:'11111111-1111-4111-8111-111111111111',cwd:'/project'}},
  {timestamp:'2026-12-07T00:00:01Z',type:'event_msg',payload:{type:'user_message',message:'Question'}},
  {timestamp:'2026-12-07T00:00:02Z',type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'Answer'},
   {type:'input_image',image_url:`data:image/png;base64,${image.toString('base64')}`},
   {type:'input_audio',audio_url:`data:audio/wav;base64,${audio.toString('base64')}`},
   {type:'input_image',file_id:'external-image'}]}},
  {timestamp:'2026-12-07T00:00:03Z',type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{total_tokens:12}}}},
  {timestamp:'2026-12-07T00:00:04Z',type:'response_item',payload:{type:'function_call',name:'shell',arguments:JSON.stringify({api_key:'must-not-archive',command:'pwd'})}},
  {timestamp:'2026-12-07T00:00:05Z',type:'response_item',payload:{type:'function_call_output',output:[
   {type:'input_image',image_url:`data:image/png;base64,${image.toString('base64')}`},{type:'input_audio',file_id:'external-audio'}]}},
  {timestamp:'2026-12-07T00:00:06Z',type:'response_item',payload:{type:'custom_tool_call_output',output:[
   {type:'input_audio',audio_url:`data:audio/wav;base64,${audio.toString('base64')}`},{type:'input_image',image_url:'https://example.invalid/signed-image'}]}},
 ]
 writeFileSync(path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n')
 const archive=realpathSync(mkdtempSync(join(tmpdir(),'codex-v2-archive-')));roots.push(archive)
 const grants={owner:['demo'],reader:['demo'],outsider:[]}
 const legacy=new ExportService(archive,grants,{codex:{project:'demo',kind:'codex',root}})
 return {root,day,path,image,audio,legacy,v2:new ExportV2Service(archive,legacy,grants)}
}
it('publishes Codex physical rollout events and text through the v2 catalog',async()=>{
 const f=fixture();assert.equal(f.v2.sources('owner','demo').sources[0]?.kind,'codex')
 const result=await f.v2.run('owner','demo','codex');assert.equal(result.status.state,'published')
 const listed=await f.v2.query('reader','demo','codex',{type:'list'});assert.equal(listed.items.length,1)
 const conversation=listed.items[0]!.id
 const records=await f.v2.query('reader','demo','codex',{type:'records',conversation})
 assert.deepEqual(records.items.map(item=>item.role),['user','assistant','event_msg','response_item','response_item','response_item'])
 assert.deepEqual(records.items[1]?.attachments.map(item=>item.sha256),[f.image,f.audio].map(value=>createHash('sha256').update(value).digest('hex')))
 const readerScope={principal:'reader',project:'demo',source:f.legacy.configuredSource('reader','demo','codex').key}
 assert.ok(records.items[1]?.attachments.every(item=>f.v2.attachments.verify(readerScope,item)))
 assert.equal(records.items[4]?.attachments[0]?.sha256,createHash('sha256').update(f.image).digest('hex'))
 assert.equal(records.items[5]?.attachments[0]?.sha256,createHash('sha256').update(f.audio).digest('hex'))
 const content=await f.v2.query('reader','demo','codex',{type:'text',conversation,message:'line:3'});assert.equal(content.content,'Answer')
 const raw=await f.v2.query('reader','demo','codex',{type:'raw',conversation,message:'line:4'});assert.match(Buffer.from(raw.data,'base64').toString(),/total_tokens/)
 const mediaRaw=await f.v2.query('reader','demo','codex',{type:'raw',conversation,message:'line:3'});assert.doesNotMatch(Buffer.from(mediaRaw.data,'base64').toString(),/aW5saW5lIGltYWdlIGJ5dGVz|aW5saW5lIGF1ZGlvIGJ5dGVz/)
 const toolMediaRaw=await f.v2.query('reader','demo','codex',{type:'raw',conversation,message:'line:6'});assert.doesNotMatch(Buffer.from(toolMediaRaw.data,'base64').toString(),/aW5saW5lIGltYWdlIGJ5dGVz/)
 const toolRaw=await f.v2.query('reader','demo','codex',{type:'raw',conversation,message:'line:5'});assert.doesNotMatch(Buffer.from(toolRaw.data,'base64').toString(),/must-not-archive/)
 const facts=await f.v2.query('owner','demo','codex',{type:'facts',job:result.status.job,kind:'missing'});assert.equal(facts.items[0]?.code,'codex_external_media_not_copied')
 await assert.rejects(f.v2.query('outsider','demo','codex',{type:'list'}),/forbidden/)
})
it('rejects a changed source during paged resume',async()=>{
 const f=fixture(),second=join(f.day,'rollout-second.jsonl')
 writeFileSync(second,JSON.stringify({type:'session_meta',payload:{id:'second'}})+'\n')
 const first=await f.v2.run('owner','demo','codex');assert.equal(first.status.state,'paused')
 writeFileSync(f.path,JSON.stringify({type:'session_meta',payload:{id:'changed'}})+'\n')
 await assert.rejects(f.v2.run('owner','demo','codex',1,first.status.job,first.status.resume!),/fingerprint|source/i)
})
it('records malformed rollout as a file failure and limits unrelated directory entries',async()=>{
 const f=fixture();writeFileSync(f.path,'not-json\n')
 const result=await f.v2.run('owner','demo','codex')
 const facts=await f.v2.query('owner','demo','codex',{type:'facts',job:result.status.job,kind:'failure'})
 assert.equal(facts.items[0]?.code,'invalid_codex_rollout')
 for(let i=0;i<8200;i++)writeFileSync(join(f.root,`unrelated-${i}`),'')
 assert.throws(()=>codexInventory(f.root),/entry limit/)
})
it('reports malformed identifiers and text as file failures',async()=>{
 const f=fixture()
 writeFileSync(f.path,JSON.stringify({type:'session_meta',payload:{id:'x'.repeat(5000)}})+'\n')
 const result=await f.v2.run('owner','demo','codex')
 const facts=await f.v2.query('owner','demo','codex',{type:'facts',job:result.status.job,kind:'failure'})
 assert.equal(facts.items[0]?.code,'invalid_codex_rollout')
 writeFileSync(f.path,JSON.stringify({type:'session_meta',payload:{id:'good'}})+'\n'+JSON.stringify({type:'event_msg',payload:{type:'user_message',message:'\ud800'}})+'\n')
 const next=await f.v2.run('owner','demo','codex')
 const later=await f.v2.query('owner','demo','codex',{type:'facts',job:next.status.job,kind:'failure'})
 assert.equal(later.items[0]?.code,'invalid_codex_rollout')
})
it('rejects malformed inline data before publishing any media',async()=>{
 const f=fixture(),lines=readFileSync(f.path,'utf8').trimEnd().split('\n')
 const row=JSON.parse(lines[2]!) as {payload:{content:Array<Record<string,unknown>>}}
 row.payload.content[1]!.image_url='data:image/png;base64,not-valid!'
 lines[2]=JSON.stringify(row);writeFileSync(f.path,lines.join('\n')+'\n')
 const done=await f.v2.run('owner','demo','codex')
 const facts=await f.v2.query('owner','demo','codex',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(facts.items[0]?.code,'invalid_codex_rollout')
 const scope={principal:'owner',project:'demo',source:f.legacy.configuredSource('owner','demo','codex').key}
 assert.equal(f.v2.attachments.verify(scope,{id:'line:3:media:0',fileName:'media-0.png',sha256:createHash('sha256').update(f.image).digest('hex'),size:f.image.length}),false)
})
it('scrubs nonstring media URLs and declines mismatched media types',async()=>{
 const f=fixture(),lines=readFileSync(f.path,'utf8').trimEnd().split('\n')
 const row=JSON.parse(lines[2]!) as {payload:{content:Array<Record<string,unknown>>}}
 row.payload.content[1]!.image_url={url:'https://example.invalid/?token=must-not-archive'}
 row.payload.content[2]!.audio_url=`data:image/png;base64,${f.image.toString('base64')}`
 lines[2]=JSON.stringify(row);writeFileSync(f.path,lines.join('\n')+'\n')
 const done=await f.v2.run('owner','demo','codex')
 const listed=await f.v2.query('owner','demo','codex',{type:'list'})
 const raw=await f.v2.query('owner','demo','codex',{type:'raw',conversation:listed.items[0]!.id,message:'line:3'})
 assert.doesNotMatch(Buffer.from(raw.data,'base64').toString(),/must-not-archive/)
 const records=await f.v2.query('owner','demo','codex',{type:'records',conversation:listed.items[0]!.id})
 assert.equal(records.items[2]?.attachments.length,0)
 const facts=await f.v2.query('owner','demo','codex',{type:'facts',job:done.status.job,kind:'missing'})
 assert.equal(facts.items[0]?.code,'codex_external_media_not_copied')
})
it('extracts media from JSON encoded structured tool output',async()=>{
 const f=fixture(),lines=readFileSync(f.path,'utf8').trimEnd().split('\n')
 const row=JSON.parse(lines[5]!) as {payload:{output:unknown}}
 row.payload.output=JSON.stringify([{type:'input_image',image_url:`data:image/png;base64,${f.image.toString('base64')}`}])
 lines[5]=JSON.stringify(row);writeFileSync(f.path,lines.join('\n')+'\n')
 await f.v2.run('owner','demo','codex')
 const listed=await f.v2.query('owner','demo','codex',{type:'list'})
 const records=await f.v2.query('owner','demo','codex',{type:'records',conversation:listed.items[0]!.id})
 assert.equal(records.items[4]?.attachments[0]?.sha256,createHash('sha256').update(f.image).digest('hex'))
 const raw=await f.v2.query('owner','demo','codex',{type:'raw',conversation:listed.items[0]!.id,message:'line:6'})
 assert.doesNotMatch(Buffer.from(raw.data,'base64').toString(),/aW5saW5lIGltYWdlIGJ5dGVz/)
})
it('inventories hundreds of rollouts and reports oversized files without rejecting the source',async()=>{
 const f=fixture(),oversized=join(f.day,'rollout-0000.jsonl')
 writeFileSync(oversized,'');truncateSync(oversized,1024*1024*1024+1)
 for(let i=1;i<=300;i++)writeFileSync(join(f.day,`rollout-${String(i).padStart(4,'0')}.jsonl`),
  JSON.stringify({type:'session_meta',payload:{id:`session-${i}`}})+'\n')
 const inventory=codexInventory(f.root)
 assert.equal(inventory.files.length,302)
 const first=await f.v2.run('owner','demo','codex')
 assert.equal(first.status.state,'paused')
 const facts=await f.v2.query('owner','demo','codex',{type:'facts',job:first.status.job,kind:'failure'})
 assert.equal(facts.items[0]?.code,'codex_file_too_large')
})

it('streams valid rollouts larger than 32 MiB and retains the final raw record',async()=>{
 const f=fixture()
 writeFileSync(f.path,JSON.stringify({type:'session_meta',payload:{id:'large-session'}})+'\n')
 const padding='x'.repeat(1024*1024)
 for(let i=0;i<34;i++)appendFileSync(f.path,JSON.stringify({type:'event_msg',payload:{type:'fixture',index:i,padding}})+'\n')
 appendFileSync(f.path,JSON.stringify({type:'event_msg',payload:{type:'user_message',message:'final streamed question'}})+'\n')
 const result=await f.v2.run('owner','demo','codex')
 assert.equal(result.status.counts.failures,0)
 assert.equal(result.status.counts.messages,35)
 const conversation=(await f.v2.query('owner','demo','codex',{type:'list'})).items[0]!.id
 const text=await f.v2.query('reader','demo','codex',{type:'text',conversation,message:'line:36'})
 assert.equal(text.content,'final streamed question')
 const raw=await f.v2.query('reader','demo','codex',{type:'raw',conversation,message:'line:36'})
 assert.equal(JSON.parse(Buffer.from(raw.data,'base64').toString()).payload.message,'final streamed question')
 const actual=createHash('sha256')
 let cursor:string|undefined
 do{
  const fragment=await f.v2.query('reader','demo','codex',{type:'raw',conversation,message:'line:2',cursor})
  actual.update(Buffer.from(fragment.data,'base64'))
  cursor=fragment.nextCursor??undefined
 }while(cursor)
 assert.equal(actual.digest('hex'),createHash('sha256').update(JSON.stringify({type:'event_msg',payload:{type:'fixture',index:0,padding}})).digest('hex'))
})

it('does not publish a partially sealed rollout when a late record is malformed',async()=>{
 const f=fixture()
 appendFileSync(f.path,'not-json\n')
 // A stable malformed source must fail preflight before allocating blobs.
 f.v2.chunks.putText=async()=>{throw new Error('unexpected chunk write for malformed source')}
 const done=await f.v2.run('owner','demo','codex')
 assert.equal(done.status.counts.failures,1)
 assert.equal(done.status.counts.messages,0)
 assert.deepEqual((await f.v2.query('owner','demo','codex',{type:'list'})).items,[])
})

it('rejects a source changed while streaming instead of publishing sealed rows',async()=>{
 const f=fixture(),original=f.v2.chunks.putText.bind(f.v2.chunks)
 let changed=false
 f.v2.chunks.putText=async(...args:Parameters<typeof original>)=>{
  const result=await original(...args)
  if(!changed){changed=true;appendFileSync(f.path,'\n')}
  return result
 }
 // Catalog bounds producer errors before they cross the public service API.
 await assert.rejects(f.v2.run('owner','demo','codex'),/storage_failed/)
 assert.deepEqual((await f.v2.query('owner','demo','codex',{type:'list'})).items,[])
})
it('keeps Codex session metadata out of conversation messages while preserving its original record',async()=>{
 const f=fixture();const result=await f.v2.run('owner','demo','codex');assert.equal(result.status.state,'published')
 const conversation=(await f.v2.query('reader','demo','codex',{type:'list'})).items[0]!.id
 const records=await f.v2.query('reader','demo','codex',{type:'records',conversation})
 assert.equal(records.items.some(item=>item.role==='session_meta'),false)
 assert.equal(records.items[0]?.id,'line:2')
 assert.equal(records.items.length,6)
 const raw=await f.v2.query('reader','demo','codex',{type:'raw',conversation})
 const envelope=JSON.parse(Buffer.from(raw.data,'base64').toString('utf8'))
 assert.equal(envelope.nativeSessionId,'11111111-1111-4111-8111-111111111111')
 assert.equal(envelope.sessionMetaRawIds.length,1)
 assert.equal(typeof envelope.sessionMetaRawIds[0],'string')
})
