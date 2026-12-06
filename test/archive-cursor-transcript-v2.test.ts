import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,copyFileSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,it} from 'node:test'
import assert from 'node:assert/strict'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'
import {cursorTranscriptInventory} from '../src/archive/catalog-cursor-transcript-producer.ts'

const roots:string[]=[]
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'cursor-transcripts-')));roots.push(root)
 const project=join(root,'project-one'),transcripts=join(project,'agent-transcripts'),chat=join(transcripts,'chat-1')
 mkdirSync(chat,{recursive:true,mode:0o700})
 const path=join(chat,'chat-1.jsonl')
 const rows=[
  {role:'user',message:{content:[{type:'text',text:'<user_info>private context</user_info><user_query>Build a parser</user_query>'}]}},
  {role:'assistant',message:{content:[{type:'reasoning',text:'First inspect the schema'},{type:'tool-call',toolName:'read',input:'{"api_key":"secret-value"}',output:'{"api_key":"output-secret"}'},{type:'text',text:'Parser ready'}]}},
  {type:'error',error:'A recoverable native warning'},
 ]
 writeFileSync(path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n')
 const archive=mkdtempSync(join(tmpdir(),'cursor-archive-'));roots.push(archive)
 const grants={owner:['demo'],reader:['demo'],outsider:[]}
 const legacy=new ExportService(archive,grants,{cursor:{project:'demo',kind:'cursor-editor-jsonl',root}})
 return {root,path,v2:new ExportV2Service(archive,legacy,grants)}
}

it('exports Cursor project transcript rows with raw records and scoped offline queries',async()=>{
 const {v2}=fixture()
 assert.equal(v2.sources('owner','demo').sources[0]?.kind,'cursor-editor-jsonl')
 const done=await v2.run('owner','demo','cursor')
 assert.equal(done.status.state,'published')
 assert.equal(done.status.completeness,'partial')
 const listed=await v2.query('reader','demo','cursor',{type:'list'})
 assert.equal(listed.items[0]?.title,'Build a parser')
 const conversation=listed.items[0]!.id
 const records=await v2.query('reader','demo','cursor',{type:'records',conversation})
 assert.deepEqual(records.items.map(item=>item.role),['user','assistant','error'])
 const content=await v2.query('reader','demo','cursor',{type:'text',conversation,message:'line:1'})
 assert.equal(content.content,'Build a parser')
 const raw=await v2.query('reader','demo','cursor',{type:'raw',conversation,message:'line:2'})
 assert.doesNotMatch(Buffer.from(raw.data,'base64').toString(),/secret-value/)
 assert.doesNotMatch(Buffer.from(raw.data,'base64').toString(),/output-secret/)
 const gaps=await v2.query('owner','demo','cursor',{type:'facts',job:done.status.job,kind:'missing'})
 assert.equal(gaps.items.some(item=>item.code==='cursor_transcript_may_omit_editor_store_and_subagents'),true)
 await assert.rejects(v2.query('outsider','demo','cursor',{type:'list'}),/forbidden/)
})

it('keeps a stable conversation ID when Cursor migrates a flat transcript into a session folder',async()=>{
 const {root,path,v2}=fixture()
 const flat=join(root,'project-one','agent-transcripts','chat-1.jsonl')
 renameSync(path,flat)
 await v2.run('owner','demo','cursor')
 const before=await v2.query('owner','demo','cursor',{type:'list'})
 renameSync(flat,path)
 await v2.run('owner','demo','cursor')
 const after=await v2.query('owner','demo','cursor',{type:'list'})
 assert.deepEqual(after.items.map(item=>item.id),before.items.map(item=>item.id))
})

it('reports divergent flat and nested copies as a session conflict',async()=>{
 const {root,v2}=fixture()
 writeFileSync(join(root,'project-one','agent-transcripts','chat-1.jsonl'),JSON.stringify({role:'user',message:{content:'Different'}})+'\n')
 const done=await v2.run('owner','demo','cursor')
 const facts=await v2.query('owner','demo','cursor',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(facts.items.some(item=>item.code==='conflicting_cursor_transcripts'),true)
})

it('binds both conflicting copies to the inventory fingerprint',()=>{
 const {root}=fixture()
 const flat=join(root,'project-one','agent-transcripts','chat-1.jsonl')
 writeFileSync(flat,JSON.stringify({role:'user',message:{content:'Different'}})+'\n')
 const first=cursorTranscriptInventory(root).fingerprint
 writeFileSync(flat,JSON.stringify({role:'user',message:{content:'Changed again'}})+'\n')
 assert.notEqual(cursorTranscriptInventory(root).fingerprint,first)
})

it('reports excessive nesting as one bad Cursor file while exporting the next',async()=>{
 const {root,path,v2}=fixture()
 writeFileSync(path,JSON.stringify({role:'user',message:{content:'Bad'},extra:JSON.parse('['.repeat(80)+'0'+']'.repeat(80))})+'\n')
 const second=join(root,'project-two','agent-transcripts');mkdirSync(second,{recursive:true,mode:0o700})
 writeFileSync(join(second,'chat-2.jsonl'),JSON.stringify({role:'user',message:{content:[{type:'text',text:'Good'}]}})+'\n')
 const first=await v2.run('owner','demo','cursor')
 const done=await v2.run('owner','demo','cursor',1,first.status.job,first.status.resume!)
 const facts=await v2.query('owner','demo','cursor',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(facts.items.some(item=>item.code==='invalid_cursor_transcript'),true)
 const listed=await v2.query('owner','demo','cursor',{type:'list'})
 assert.equal(listed.items.length,1)
})

it('invalidates a paused Cursor export if a transcript changes',async()=>{
 const {root,path,v2}=fixture()
 const project=join(root,'project-two','agent-transcripts');mkdirSync(project,{recursive:true,mode:0o700})
 writeFileSync(join(project,'chat-2.jsonl'),JSON.stringify({role:'user',message:{content:'Second chat'}})+'\n')
 const first=await v2.run('owner','demo','cursor')
 assert.equal(first.status.state,'paused')
 writeFileSync(path,JSON.stringify({role:'user',message:{content:'Changed'}})+'\n')
 await assert.rejects(v2.run('owner','demo','cursor',1,first.status.job,first.status.resume!),/fingerprint|source/i)
})

it('deduplicates identical flat and nested copies of one Cursor chat',async()=>{
 const {root,path,v2}=fixture()
 copyFileSync(path,join(root,'project-one','agent-transcripts','chat-1.jsonl'))
 const done=await v2.run('owner','demo','cursor')
 assert.equal(done.status.state,'published')
 const listed=await v2.query('owner','demo','cursor',{type:'list'})
 assert.equal(listed.items.length,1)
})
