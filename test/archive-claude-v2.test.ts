import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,it} from 'node:test'
import assert from 'node:assert/strict'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'
import {claudeInventory} from '../src/archive/catalog-claude-producer.ts'

const roots:string[]=[]
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
const id='11111111-1111-4111-8111-111111111111'
const sha=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex')
function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'claude-v2-')));roots.push(root)
 const project=join(root,'-workspace');mkdirSync(project,{mode:0o700})
 const image=Buffer.from('small image bytes'),path=join(project,`${id}.jsonl`)
 const rows=[
  {type:'user',uuid:'u',sessionId:id,parentUuid:null,timestamp:'2026-12-01T00:00:00Z',message:{role:'user',content:'Question'}},
  {type:'assistant',uuid:'a',sessionId:id,parentUuid:'u',timestamp:'2026-12-01T00:00:01Z',message:{role:'assistant',content:[{type:'text',text:'Answer'},{type:'tool_use',id:'tool-1',name:'Read',input:{api_key:'tool-secret'}},{type:'image',source:{type:'base64',media_type:'image/png',data:image.toString('base64')}}]}},
  {type:'user',uuid:'r',sessionId:id,parentUuid:'a',message:{role:'user',content:[{type:'tool_result',tool_use_id:'tool-1',content:'Tool output'}]}},
  {type:'progress',uuid:'p',sessionId:id,parentUuid:'r',data:{kind:'progress'}},
 ]
 writeFileSync(path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n')
 const archive=realpathSync(mkdtempSync(join(tmpdir(),'claude-v2-archive-')));roots.push(archive)
 const grants={owner:['demo'],reader:['demo'],outsider:[]}
 const legacy=new ExportService(archive,grants,{claude:{project:'demo',kind:'claude',root}})
 return {root,path,image,v2:new ExportV2Service(archive,legacy,grants),legacy}
}

it('exports Claude physical rows, filtered raw and inline image bytes through v2',async()=>{
 const f=fixture()
 assert.equal(f.v2.sources('owner','demo').sources[0]?.kind,'claude')
 const done=await f.v2.run('owner','demo','claude')
 assert.equal(done.status.state,'published')
 const listed=await f.v2.query('reader','demo','claude',{type:'list'})
 const conversation=listed.items[0]!.id
 const records=await f.v2.query('reader','demo','claude',{type:'records',conversation})
 assert.deepEqual(records.items.map(item=>item.role),['user','assistant','user','progress'])
 const content=await f.v2.query('reader','demo','claude',{type:'text',conversation,message:'line:2'})
 assert.match(content.content,/Answer/)
 assert.equal(records.items[1]?.attachments[0]?.sha256,sha(f.image))
 assert.ok(f.v2.attachments.verify({principal:'reader',project:'demo',source:f.legacy.configuredSource('reader','demo','claude').key},records.items[1]!.attachments[0]!))
 const raw=await f.v2.query('reader','demo','claude',{type:'raw',conversation,message:'line:2'})
 assert.doesNotMatch(Buffer.from(raw.data,'base64').toString(),/tool-secret|c21hbGwgaW1hZ2UgYnl0ZXM=/)
 await assert.rejects(f.v2.query('outsider','demo','claude',{type:'list'}),/forbidden/)
})

it('exports nested Claude subagent physical rows',async()=>{
 const f=fixture(),subagents=join(f.root,'-workspace',id,'subagents','workflows','run-one','step-a','step-b','step-c','step-d')
 mkdirSync(subagents,{recursive:true,mode:0o700})
 writeFileSync(join(subagents,'agent-helper.jsonl'),JSON.stringify({type:'assistant',uuid:'s',sessionId:id,message:{role:'assistant',content:'Subagent answer'}})+'\n')
 writeFileSync(join(subagents,'agent-helper.meta.json'),JSON.stringify({toolUseId:'parent-tool',parentAgentId:'parent-agent',api_key:'sidecar-secret'}))
 const first=await f.v2.run('owner','demo','claude')
 assert.equal(first.status.state,'paused')
 const done=await f.v2.run('owner','demo','claude',1,first.status.job,first.status.resume!)
 assert.equal(done.status.state,'published')
 const listed=await f.v2.query('owner','demo','claude',{type:'list'})
 assert.equal(listed.items.length,2)
 const sub=listed.items.find(item=>item.title==='agent-helper')
 assert.ok(sub)
 const raw=await f.v2.query('owner','demo','claude',{type:'raw',conversation:sub.id})
 const value=Buffer.from(raw.data,'base64').toString()
 assert.match(value,/parent-tool/)
 assert.doesNotMatch(value,/sidecar-secret/)
})

it('rejects a changed Claude source while resuming a paged export',async()=>{
 const f=fixture(),project=join(f.root,'-second');mkdirSync(project,{mode:0o700})
 writeFileSync(join(project,`${id}.jsonl`),JSON.stringify({type:'user',uuid:'other',sessionId:id,message:{role:'user',content:'Other'}})+'\n')
 const first=await f.v2.run('owner','demo','claude')
 assert.equal(first.status.state,'paused')
 writeFileSync(f.path,JSON.stringify({type:'user',uuid:'changed',sessionId:id,message:{role:'user',content:'Changed'}})+'\n')
 await assert.rejects(f.v2.run('owner','demo','claude',1,first.status.job,first.status.resume!),/fingerprint|source/i)
})

it('bounds the whole Claude directory scan including unrelated entries',()=>{
 const f=fixture()
 for(let i=0;i<8200;i++)writeFileSync(join(f.root,`unrelated-${i}`),'')
 assert.throws(()=>claudeInventory(f.root),/entry limit/)
})

it('rejects invalid raw before creating an unreferenced media attachment',async()=>{
 const f=fixture(),lines=readFileSync(f.path,'utf8').trimEnd().split('\n')
 const row=JSON.parse(lines[1]!) as Record<string,unknown>
 row['x'.repeat(5000)]='too long'
 lines[1]=JSON.stringify(row)
 writeFileSync(f.path,lines.join('\n')+'\n')
 const done=await f.v2.run('owner','demo','claude')
 const facts=await f.v2.query('owner','demo','claude',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(facts.items.some(item=>item.code==='invalid_claude_raw'),true)
 const scope={principal:'owner',project:'demo',source:f.legacy.configuredSource('owner','demo','claude').key}
 assert.equal(f.v2.attachments.verify(scope,{id:'line:2:media:0',fileName:'media-0.png',sha256:sha(f.image),size:f.image.length}),false)
})
it('reports a transcript-looking file outside the supported UUID layout instead of silently skipping it',async()=>{
 const f=fixture();writeFileSync(join(f.root,'-workspace','legacy-notes.jsonl'),JSON.stringify({type:'user',message:{role:'user',content:'hidden'}})+'\n')
 let done=await f.v2.run('owner','demo','claude')
 while(done.status.state!=='published'&&done.status.resume)done=await f.v2.run('owner','demo','claude',1,done.status.job,done.status.resume)
 assert.equal(done.status.state,'published')
 assert.equal(done.status.completeness,'partial')
 assert.equal(done.status.counts.failures,1)
 const facts=await f.v2.query('owner','demo','claude',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(facts.items.some(item=>item.code==='claude_unsupported_transcript_name'&&String(item.record).includes('legacy-notes.jsonl')),true)
 const listed=await f.v2.query('reader','demo','claude',{type:'list'})
 assert.equal(listed.items.length,1)
})
