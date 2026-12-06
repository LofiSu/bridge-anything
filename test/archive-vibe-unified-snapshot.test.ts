import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,it} from 'node:test'
import assert from 'node:assert/strict'
import {readVibeUnifiedGeneration,readVibeUnifiedLog,vibeUnifiedLayout} from '../src/archive/vibe-unified-snapshot.ts'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

const roots:string[]=[]
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
const sha=(data:string)=>createHash('sha256').update(data).digest('hex')
function fixture(extraEntries:Record<string,unknown>[]=[]){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'vibe-unified-')));roots.push(root)
 const session=join(root,'session-1');mkdirSync(session,{mode:0o700})
 const generations=join(session,'generations');mkdirSync(generations,{mode:0o700})
 const generation=join(generations,'0000000000000001');mkdirSync(generation,{mode:0o700})
 const journal=join(session,'journal');mkdirSync(journal,{mode:0o700})
 writeFileSync(join(session,'meta.json'),JSON.stringify({session_id:'session-1',title:'Test'}))
 const projection=JSON.stringify({session_id:'session-1',watermark:1,snapshot:{history:{entries:[{id:'m1',index:0,type:'message',role:'user',generationStatus:'complete',createdAt:1700000000000,updatedAt:1700000000000,content:[{type:'text',text:'before'}]},...extraEntries]}}})
 writeFileSync(join(generation,'projection.json'),projection+'\n')
 const manifest=JSON.stringify({session_id:'session-1',generation:'0000000000000001',snapshot_sequence:1,
  projection_state:{path:'projection.json',sha256:sha(projection)},recovery_journal_segment:{path:'journal/0000000000000002.jsonl',first_sequence:2}})
 writeFileSync(join(generation,'manifest.json'),manifest+'\n')
 writeFileSync(join(session,'CURRENT'),JSON.stringify({store_format:'mistral.vibe.unified-session-store/v1',session_id:'session-1',generation:'0000000000000001',snapshot_sequence:1,manifest_sha256:sha(manifest)})+'\n')
 const recordBody='{"payload":{"watermark":2,"delta":[{"op":"append_entry","entry":{"id":"m2","index":1,"type":"message","role":"assistant","generationStatus":"complete","createdAt":1700000001000,"updatedAt":1700000001000,"content":[{"type":"text","text":"after"}]}}]},"previous_record_sha256":null,"recovery_journal_record_version":1,"sequence":2,"type":"projection_delta"}'
 const record=recordBody.slice(0,-1)+',"record_sha256":"'+sha(recordBody)+'"}'
 writeFileSync(join(journal,'0000000000000002.jsonl'),record+'\n')
 return {root,session,journal,record}
}

it('replays committed projection changes after the generation snapshot',()=>{
 const {session}=fixture(),snapshot=readVibeUnifiedGeneration(session)
 assert.deepEqual(snapshot.entries.map(entry=>entry.id),['m1','m2'])
 assert.deepEqual(snapshot.entries[1]?.content,[{type:'text',text:'after'}])
})

it('rejects a journal record whose digest changed',()=>{
 const {session,journal,record}=fixture()
 writeFileSync(join(journal,'0000000000000002.jsonl'),record.replace('after','altered')+'\n')
 assert.throws(()=>readVibeUnifiedGeneration(session),/digest mismatch/)
})

it('exports replayed history through the authorized catalog and offline query',async()=>{
 const {root}=fixture(),archive=mkdtempSync(join(tmpdir(),'vibe-unified-archive-'));roots.push(archive)
 const grants={owner:['demo'],reader:['demo'],outsider:[]}
 const legacy=new ExportService(archive,grants,{vibe:{project:'demo',kind:'vibe-unified-generation',root}})
 const service=new ExportV2Service(archive,legacy,grants)
 assert.equal(service.sources('owner','demo').sources[0]?.kind,'vibe-unified-generation')
 const done=await service.run('owner','demo','vibe')
 assert.equal(done.status.state,'published')
 assert.equal(done.status.completeness,'partial')
 const listed=await service.query('reader','demo','vibe',{type:'list'})
 assert.equal(listed.items[0]?.title,'Test')
 const records=await service.query('reader','demo','vibe',{type:'records',conversation:'session-1'})
 assert.deepEqual(records.items.map(item=>item.role),['user','assistant'])
 const text=await service.query('reader','demo','vibe',{type:'text',conversation:'session-1',message:'m2'})
 assert.equal(text.content,'after')
 assert.equal(records.items[1]?.timestamp,'2023-11-14T22:13:21.000Z')
 await assert.rejects(service.query('outsider','demo','vibe',{type:'list'}),/forbidden/)
})

it('redacts JSON encoded tool arguments in archived raw history',async()=>{
 const {root}=fixture([{id:'call-1',index:1,type:'tool_call',name:'read',arguments:'{"api_key":"secret-value"}',createdAt:1700000000000},{id:'call-2',index:2,type:'tool_call',name:'read',arguments:'["sk-secret"]',createdAt:1700000000000}])
 const archive=mkdtempSync(join(tmpdir(),'vibe-unified-archive-'));roots.push(archive)
 const grants={owner:['demo']},legacy=new ExportService(archive,grants,{vibe:{project:'demo',kind:'vibe-unified-generation',root}})
 const service=new ExportV2Service(archive,legacy,grants)
 await service.run('owner','demo','vibe')
 const raw=await service.query('owner','demo','vibe',{type:'raw',conversation:'session-1',message:'call-1'})
 assert.doesNotMatch(Buffer.from(raw.data,'base64').toString(),/secret-value/)
 const array=await service.query('owner','demo','vibe',{type:'raw',conversation:'session-1',message:'call-2'})
 assert.doesNotMatch(Buffer.from(array.data,'base64').toString(),/sk-secret/)
})

it('indexes native effect output for offline search',async()=>{
 const {root}=fixture([{id:'effect-1',index:1,type:'effect',title:'shell',state:{status:'completed',outputText:'result-42'},createdAt:1700000000000}])
 const archive=mkdtempSync(join(tmpdir(),'vibe-unified-archive-'));roots.push(archive)
 const grants={owner:['demo']},legacy=new ExportService(archive,grants,{vibe:{project:'demo',kind:'vibe-unified-generation',root}})
 const service=new ExportV2Service(archive,legacy,grants)
 await service.run('owner','demo','vibe')
 const result=await service.query('owner','demo','vibe',{type:'search',text:'result-42'})
 assert.equal(result.items[0]?.message,'effect-1')
})

it('keeps native entry IDs stable when an earlier projection entry is removed',async()=>{
 const {root,session,journal,record}=fixture(),archive=mkdtempSync(join(tmpdir(),'vibe-unified-archive-'));roots.push(archive)
 const grants={owner:['demo']},legacy=new ExportService(archive,grants,{vibe:{project:'demo',kind:'vibe-unified-generation',root}})
 const service=new ExportV2Service(archive,legacy,grants)
 await service.run('owner','demo','vibe')
 const removal=signedRecord({watermark:3,delta:[{op:'remove_entry',id:'m1'}]},3,(JSON.parse(record) as Record<string,string>).record_sha256)
 writeFileSync(join(journal,'0000000000000002.jsonl'),record+'\n'+removal+'\n')
 const done=await service.run('owner','demo','vibe')
 assert.equal(done.status.state,'published')
 const records=await service.query('owner','demo','vibe',{type:'records',conversation:'session-1'})
 assert.equal(records.items.filter(item=>item.id==='m2').length,1)
 assert.deepEqual(readVibeUnifiedGeneration(session).entries.map(item=>item.id),['m2'])
})

it('reports ambiguous duplicate native IDs instead of conflating snapshots',async()=>{
 const {root}=fixture([{id:'m1',type:'message',role:'user',content:[{type:'text',text:'second copy'}],createdAt:1700000000000}])
 const archive=mkdtempSync(join(tmpdir(),'vibe-unified-archive-'));roots.push(archive)
 const grants={owner:['demo']},legacy=new ExportService(archive,grants,{vibe:{project:'demo',kind:'vibe-unified-generation',root}})
 const service=new ExportV2Service(archive,legacy,grants),done=await service.run('owner','demo','vibe')
 assert.equal(done.status.completeness,'partial')
 const failures=await service.query('owner','demo','vibe',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(failures.items[0]?.code,'ambiguous_vibe_unified_entry_identity')
 const listed=await service.query('owner','demo','vibe',{type:'list'})
 assert.equal(listed.items.length,0)
})

it('reports subagent history that the generation adapter has not copied',async()=>{
 const {root}=fixture();mkdirSync(join(root,'child-abc123'),{mode:0o700})
 const archive=mkdtempSync(join(tmpdir(),'vibe-unified-archive-'));roots.push(archive)
 const grants={owner:['demo']},legacy=new ExportService(archive,grants,{vibe:{project:'demo',kind:'vibe-unified-generation',root}})
 const service=new ExportV2Service(archive,legacy,grants),done=await service.run('owner','demo','vibe')
 assert.equal(done.status.completeness,'partial')
 const missing=await service.query('owner','demo','vibe',{type:'facts',job:done.status.job,kind:'missing'})
 assert.ok(missing.items.some(item=>item.code==='vibe_unified_subagent_history_not_copied'))
})

it('rejects a newer store format and a signed projection watermark rollback',()=>{
 const {session,journal,record}=fixture()
 const currentPath=join(session,'CURRENT')
 const current=JSON.parse(readFileSync(currentPath,'utf8')) as Record<string,unknown>
 writeFileSync(currentPath,JSON.stringify({...current,store_format_minor:99})+'\n')
 assert.throws(()=>readVibeUnifiedGeneration(session),/unsupported.*version/)
 writeFileSync(currentPath,JSON.stringify(current)+'\n')
 const rollback=record.replace('"watermark":2','"watermark":0')
 const prefix=rollback.slice(0,rollback.lastIndexOf(',"record_sha256":"'))+'}'
 const signed=prefix.slice(0,-1)+',"record_sha256":"'+sha(prefix)+'"}'
 writeFileSync(join(journal,'0000000000000002.jsonl'),signed+'\n')
 assert.throws(()=>readVibeUnifiedGeneration(session),/watermark moved backwards/)
})

it('accepts a facts-only high watermark followed by a lower committed projection',()=>{
 const {session,journal,record}=fixture()
 const facts=signedRecord({watermark:5,delta:[]},2,null)
 const changed=signedRecord((JSON.parse(record) as Record<string,unknown>).payload,3,(JSON.parse(facts) as Record<string,string>).record_sha256)
 writeFileSync(join(journal,'0000000000000002.jsonl'),facts+'\n'+changed+'\n')
 assert.deepEqual(readVibeUnifiedGeneration(session).entries.map(entry=>entry.id),['m1','m2'])
})

it('replays replacements and removals in order across a large native history',()=>{
 const extra=Array.from({length:2000},(_,index)=>({id:`e-${index}`,type:'message',role:'assistant',content:[{type:'text',text:'before'}],createdAt:1700000000000}))
 const {session,journal,record}=fixture(extra)
 const replacements=Array.from({length:5000},(_,index)=>({op:'replace_entry',id:'e-1999',entry:{id:'e-1999',type:'message',role:'assistant',content:[{type:'text',text:`revision ${index}`}]}}))
 const delta=signedRecord({watermark:3,delta:[...replacements,{op:'remove_entry',id:'e-0'}]},3,(JSON.parse(record) as Record<string,string>).record_sha256)
 writeFileSync(join(journal,'0000000000000002.jsonl'),record+'\n'+delta+'\n')
 const items=readVibeUnifiedGeneration(session).entries
 assert.equal(items.length,2001)
 assert.equal(items.some(item=>item.id==='e-0'),false)
 assert.deepEqual(items.find(item=>item.id==='e-1999')?.content,[{type:'text',text:'revision 4999'}])
})

it('reuses replay state across many small journal records',()=>{
 const extra=Array.from({length:2000},(_,index)=>({id:`e-${index}`,type:'message',role:'assistant',content:[{type:'text',text:'before'}],createdAt:1700000000000}))
 const {session,journal,record}=fixture(extra),records=[record]
 let previous=(JSON.parse(record) as Record<string,string>).record_sha256
 for(let index=0;index<1000;index++){
  const next=signedRecord({watermark:index+3,delta:[{op:'replace_entry',id:'e-1999',entry:{id:'e-1999',type:'message',role:'assistant',content:[{type:'text',text:`revision ${index}`}]}}]},index+3,previous)
  records.push(next);previous=(JSON.parse(next) as Record<string,string>).record_sha256
 }
 writeFileSync(join(journal,'0000000000000002.jsonl'),records.join('\n')+'\n')
 assert.deepEqual(readVibeUnifiedGeneration(session).entries.find(entry=>entry.id==='e-1999')?.content,[{type:'text',text:'revision 999'}])
})

function signedRecord(payload:unknown,sequence:number,previous:string|null,type='projection_delta'){
 const body=JSON.stringify({payload,previous_record_sha256:previous,recovery_journal_record_version:1,sequence,type})
 return body.slice(0,-1)+',"record_sha256":"'+sha(body)+'"}'
}

function logFixture(){
 const {root,session,record}=fixture(),documents=join(session,'documents'),logs=join(session,'logs')
 mkdirSync(documents,{mode:0o700});mkdirSync(logs,{mode:0o700})
 const projection=JSON.parse(readFileSync(join(session,'generations','0000000000000001','projection.json'),'utf8')) as Record<string,unknown>
 projection.snapshot_sequence=2
 const document=JSON.stringify(projection),digest=sha(document)
 writeFileSync(join(documents,`${digest}.json`),document+'\n')
 const core=JSON.stringify({checkpoint_version:1,context:{messages:[]}}),coreDigest=sha(core)
 const runtime=JSON.stringify({runtime_state_version:1}),runtimeDigest=sha(runtime)
 writeFileSync(join(documents,`${coreDigest}.json`),core+'\n')
 writeFileSync(join(documents,`${runtimeDigest}.json`),runtime+'\n')
 const header=signedRecord({log_id:'a'.repeat(32),session_id:'session-1',created_at:'2026-12-06T00:00:00Z'},1,null,'log_header')
 const checkpoint=signedRecord({kind:'import',created_at:'2026-12-06T00:00:00Z',execution_state:'quiescent',checkpoint:{path:`${coreDigest}.json`,sha256:coreDigest,checkpoint_version:1},runtime_state:{path:`${runtimeDigest}.json`,sha256:runtimeDigest},projection_state:{path:`${digest}.json`,sha256:digest}},2,null,'checkpoint')
 const changed=signedRecord((JSON.parse(record) as Record<string,unknown>).payload,3,null)
 writeFileSync(join(logs,`0000000000000001-${'a'.repeat(32)}.jsonl`),[header,checkpoint,changed].join('\n')+'\n')
 writeFileSync(join(session,'CURRENT'),JSON.stringify({store_format:'mistral.vibe.unified-session-store/v1',store_format_minor:12,session_id:'session-1',layout:'log'})+'\n')
 return {root,session,logs,documents,coreDigest}
}

it('reads a Vibe log checkpoint and replays its committed tail',()=>{
 const {session}=logFixture()
 assert.deepEqual(readVibeUnifiedLog(session).entries.map(entry=>entry.id),['m1','m2'])
})

it('rejects a log whose checkpoint document is missing',()=>{
 const {session,documents,coreDigest}=logFixture()
 rmSync(join(documents,`${coreDigest}.json`))
 assert.throws(()=>readVibeUnifiedLog(session))
})

it('reports a torn log line while preserving committed history',()=>{
 const {session,logs}=logFixture(),path=join(logs,`0000000000000001-${'a'.repeat(32)}.jsonl`)
 const original=readFileSync(path,'utf8')
 writeFileSync(path,original+'{"sequence":4,"type":"projection_delta"}\n')
 const snapshot=readVibeUnifiedLog(session)
 assert.deepEqual(snapshot.entries.map(entry=>entry.id),['m1','m2'])
 assert.equal(snapshot.unreadableLogLines,1)
})

it('reports malformed JSON in a torn log line',()=>{
 const {session,logs}=logFixture(),path=join(logs,`0000000000000001-${'a'.repeat(32)}.jsonl`)
 writeFileSync(path,readFileSync(path,'utf8')+signedRecord({},4,null).slice(0,-1)+'\n')
 const snapshot=readVibeUnifiedLog(session)
 assert.deepEqual(snapshot.entries.map(entry=>entry.id),['m1','m2'])
 assert.equal(snapshot.unreadableLogLines,1)
})

it('rejects an explicit unknown Unified layout',()=>{
 const {session}=fixture(),path=join(session,'CURRENT')
 const pointer=JSON.parse(readFileSync(path,'utf8')) as Record<string,unknown>
 writeFileSync(path,JSON.stringify({...pointer,layout:'future'})+'\n')
 assert.throws(()=>vibeUnifiedLayout(session),/unsupported.*layout/)
})

it('reports an unknown session layout while exporting valid sessions in the same root',async()=>{
 const {root}=logFixture(),unsupported=join(root,'session-2'),archive=mkdtempSync(join(tmpdir(),'vibe-log-archive-'));roots.push(archive)
 mkdirSync(unsupported,{mode:0o700})
 writeFileSync(join(unsupported,'CURRENT'),JSON.stringify({store_format:'mistral.vibe.unified-session-store/v1',layout:'future'})+'\n')
 const grants={owner:['demo']},legacy=new ExportService(archive,grants,{vibe:{project:'demo',kind:'vibe-unified-log',root}})
 const service=new ExportV2Service(archive,legacy,grants),done=await service.run('owner','demo','vibe',2)
 assert.equal(done.status.state,'published')
 const records=await service.query('owner','demo','vibe',{type:'records',conversation:'session-1'})
 assert.deepEqual(records.items.map(item=>item.role),['user','assistant'])
 const failures=await service.query('owner','demo','vibe',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(failures.items.some(item=>item.code==='unsupported_vibe_unified_layout'&&item.record==='session-2'),true)
})

it('rejects resume when an unsupported session pointer changes',async()=>{
 const {root}=logFixture(),unsupported=join(root,'session-2'),archive=mkdtempSync(join(tmpdir(),'vibe-log-archive-'));roots.push(archive)
 mkdirSync(unsupported,{mode:0o700})
 const pointer=join(unsupported,'CURRENT')
 writeFileSync(pointer,JSON.stringify({layout:'future'})+'\n')
 const grants={owner:['demo']},legacy=new ExportService(archive,grants,{vibe:{project:'demo',kind:'vibe-unified-log',root}})
 const service=new ExportV2Service(archive,legacy,grants),first=await service.run('owner','demo','vibe')
 assert.equal(first.status.state,'paused')
 writeFileSync(pointer,JSON.stringify({layout:'later'})+'\n')
 await assert.rejects(service.run('owner','demo','vibe',1,first.status.job,first.status.resume!),/fingerprint|source/i)
})

it('bounds malformed log line scanning without retaining a line array',()=>{
 const {session,logs}=logFixture(),path=join(logs,`0000000000000001-${'a'.repeat(32)}.jsonl`)
 writeFileSync(path,'\n'.repeat(100000))
 assert.throws(()=>readVibeUnifiedLog(session),/has no checkpoint/)
})

it('exports Vibe log history through its separate source kind',async()=>{
 const {root,logs}=logFixture(),archive=mkdtempSync(join(tmpdir(),'vibe-log-archive-'));roots.push(archive)
 const path=join(logs,`0000000000000001-${'a'.repeat(32)}.jsonl`)
 writeFileSync(path,readFileSync(path,'utf8')+'{"sequence":4}\n')
 const grants={owner:['demo']},legacy=new ExportService(archive,grants,{vibe:{project:'demo',kind:'vibe-unified-log',root}})
 const service=new ExportV2Service(archive,legacy,grants)
 assert.equal(service.sources('owner','demo').sources[0]?.kind,'vibe-unified-log')
 const done=await service.run('owner','demo','vibe')
 assert.equal(done.status.state,'published')
 const records=await service.query('owner','demo','vibe',{type:'records',conversation:'session-1'})
 assert.deepEqual(records.items.map(item=>item.role),['user','assistant'])
 const facts=await service.query('owner','demo','vibe',{type:'facts',job:done.status.job,kind:'missing'})
 assert.equal(facts.items.some(item=>item.code==='vibe_unified_unreadable_log_lines'),true)
})
