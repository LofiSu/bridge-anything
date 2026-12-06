import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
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
 const rows=[
  {timestamp:'2026-12-07T00:00:00Z',type:'session_meta',payload:{id:'11111111-1111-4111-8111-111111111111',cwd:'/project'}},
  {timestamp:'2026-12-07T00:00:01Z',type:'event_msg',payload:{type:'user_message',message:'Question'}},
  {timestamp:'2026-12-07T00:00:02Z',type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'Answer'}]}},
  {timestamp:'2026-12-07T00:00:03Z',type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{total_tokens:12}}}},
  {timestamp:'2026-12-07T00:00:04Z',type:'response_item',payload:{type:'function_call',name:'shell',arguments:JSON.stringify({api_key:'must-not-archive',command:'pwd'})}},
 ]
 writeFileSync(path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n')
 const archive=realpathSync(mkdtempSync(join(tmpdir(),'codex-v2-archive-')));roots.push(archive)
 const grants={owner:['demo'],reader:['demo'],outsider:[]}
 const legacy=new ExportService(archive,grants,{codex:{project:'demo',kind:'codex',root}})
 return {root,day,path,v2:new ExportV2Service(archive,legacy,grants)}
}
it('publishes Codex physical rollout events and text through the v2 catalog',async()=>{
 const f=fixture();assert.equal(f.v2.sources('owner','demo').sources[0]?.kind,'codex')
 const result=await f.v2.run('owner','demo','codex');assert.equal(result.status.state,'published')
 const listed=await f.v2.query('reader','demo','codex',{type:'list'});assert.equal(listed.items.length,1)
 const conversation=listed.items[0]!.id
 const records=await f.v2.query('reader','demo','codex',{type:'records',conversation})
 assert.deepEqual(records.items.map(item=>item.role),['session_meta','user','assistant','event_msg','response_item'])
 const content=await f.v2.query('reader','demo','codex',{type:'text',conversation,message:'line:3'});assert.equal(content.content,'Answer')
 const raw=await f.v2.query('reader','demo','codex',{type:'raw',conversation,message:'line:4'});assert.match(Buffer.from(raw.data,'base64').toString(),/total_tokens/)
 const toolRaw=await f.v2.query('reader','demo','codex',{type:'raw',conversation,message:'line:5'});assert.doesNotMatch(Buffer.from(toolRaw.data,'base64').toString(),/must-not-archive/)
 const facts=await f.v2.query('owner','demo','codex',{type:'facts',job:result.status.job,kind:'missing'});assert.equal(facts.items[0]?.code,'codex_rollout_media_not_copied')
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
