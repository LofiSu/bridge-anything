import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,it} from 'node:test'
import assert from 'node:assert/strict'
import {readVibeUnifiedGeneration} from '../src/archive/vibe-unified-snapshot.ts'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

const roots:string[]=[]
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
const sha=(data:string)=>createHash('sha256').update(data).digest('hex')
function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'vibe-unified-')));roots.push(root)
 const session=join(root,'session-1');mkdirSync(session,{mode:0o700})
 const generations=join(session,'generations');mkdirSync(generations,{mode:0o700})
 const generation=join(generations,'0001');mkdirSync(generation,{mode:0o700})
 const journal=join(session,'journal');mkdirSync(journal,{mode:0o700})
 writeFileSync(join(session,'meta.json'),JSON.stringify({session_id:'session-1',title:'Test'}))
 const projection=JSON.stringify({session_id:'session-1',snapshot:{history:{entries:[{id:'m1',type:'message',role:'user',content:'before'}]}}})
 writeFileSync(join(generation,'projection.json'),projection+'\n')
 const manifest=JSON.stringify({session_id:'session-1',generation:'0001',snapshot_sequence:1,
  projection_state:{path:'projection.json',sha256:sha(projection)},recovery_journal_segment:{path:'journal/0000000000000002.jsonl',first_sequence:2}})
 writeFileSync(join(generation,'manifest.json'),manifest+'\n')
 writeFileSync(join(session,'CURRENT'),JSON.stringify({store_format:'mistral.vibe.unified-session-store/v1',session_id:'session-1',generation:'0001',snapshot_sequence:1,manifest_sha256:sha(manifest)})+'\n')
 const recordBody='{"payload":{"watermark":2,"delta":[{"op":"append_entry","entry":{"id":"m2","type":"message","role":"assistant","content":"after"}}]},"previous_record_sha256":null,"recovery_journal_record_version":1,"sequence":2,"type":"projection_delta"}'
 const record=recordBody.slice(0,-1)+',"record_sha256":"'+sha(recordBody)+'"}'
 writeFileSync(join(journal,'0000000000000002.jsonl'),record+'\n')
 return {root,session,journal,record}
}

it('replays committed projection changes after the generation snapshot',()=>{
 const {session}=fixture(),snapshot=readVibeUnifiedGeneration(session)
 assert.deepEqual(snapshot.entries.map(entry=>entry.id),['m1','m2'])
 assert.equal(snapshot.entries[1]?.content,'after')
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
 const text=await service.query('reader','demo','vibe',{type:'text',conversation:'session-1',message:'m2#1'})
 assert.equal(text.content,'after')
 await assert.rejects(service.query('outsider','demo','vibe',{type:'list'}),/forbidden/)
})
