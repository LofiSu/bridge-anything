import test from 'node:test'
import assert from 'node:assert/strict'
import {copyFileSync,mkdtempSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

function setup(format:'session-json'|'legacy-jsonl'){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-goose-v2-'))),archive=join(root,'archive'),history=join(root,'history')
 mkdirSync(archive,{mode:0o700});mkdirSync(history,{mode:0o700})
 const grants={owner:['demo'],reader:['demo'],outsider:[]}
 const legacy=new ExportService(archive,grants,{goose:{project:'demo',kind:'goose',root:history,gooseFormat:format}})
 return {archive,history,legacy,v2:new ExportV2Service(archive,legacy,grants),grants}
}
test('first-party Goose Session JSON exports ordered history, metadata and raw to offline catalog',async()=>{
 const f=setup('session-json')
 copyFileSync('test/fixtures/goose/session-first-party.json',join(f.history,'session.json'))
 const sources=f.v2.sources('owner','demo').sources
 assert.equal(sources[0]?.kind,'goose')
 const result=await f.v2.run('owner','demo','goose')
 assert.equal(result.status.state,'published')
 assert.equal(result.status.completeness,'partial')
 const listed=await f.v2.query('reader','demo','goose',{type:'list'})
 assert.equal(listed.items.length,1)
 const id=listed.items[0]!.id
 const records=await f.v2.query('reader','demo','goose',{type:'records',conversation:id})
 assert.equal(records.items.length,5)
 assert.deepEqual(records.items.map(item=>item.role),['user','assistant','assistant','user','user'])
 assert.match((await f.v2.query('reader','demo','goose',{type:'text',conversation:id,message:records.items[0]!.id})).content,/hello|help|say/i)
 const raw=await f.v2.query('reader','demo','goose',{type:'raw',conversation:id})
 assert.match(Buffer.from(raw.data,'base64').toString(),/nativeConversationId/)
 const facts=await f.v2.query('owner','demo','goose',{type:'facts',job:result.status.job,kind:'missing'})
 assert.equal(facts.items[0]?.code,'goose_media_not_copied')
 await assert.rejects(f.v2.query('outsider','demo','goose',{type:'list'}),/forbidden/)
 const reopened=new ExportV2Service(f.archive,f.legacy,f.grants)
 assert.equal((await reopened.query('reader','demo','goose',{type:'list'})).items[0]?.id,id)
})
test('legacy JSONL resumes by file, reports malformed source and refuses changed inventory',async()=>{
 const f=setup('legacy-jsonl')
 copyFileSync('test/fixtures/goose/legacy-first-party.jsonl',join(f.history,'a.jsonl'))
 writeFileSync(join(f.history,'b.jsonl'),'{bad json}\n')
 const first=await f.v2.run('owner','demo','goose',1)
 assert.equal(first.nextPosition,1)
 const second=await f.v2.run('owner','demo','goose',1,first.status.job,first.status.resume!)
 assert.equal(second.status.state,'published')
 assert.equal((await f.v2.query('owner','demo','goose',{type:'list'})).items.length,1)
 assert.equal((await f.v2.query('owner','demo','goose',{type:'facts',job:second.status.job,kind:'failure'})).items[0]?.code,'invalid_goose_source')
 const g=setup('legacy-jsonl')
 copyFileSync('test/fixtures/goose/legacy-first-party.jsonl',join(g.history,'a.jsonl'))
 copyFileSync('test/fixtures/goose/legacy-first-party.jsonl',join(g.history,'b.jsonl'))
 const paused=await g.v2.run('owner','demo','goose',1)
 writeFileSync(join(g.history,'b.jsonl'),readFileSync(join(g.history,'b.jsonl'),'utf8')+'\n')
 await assert.rejects(g.v2.run('owner','demo','goose',1,paused.status.job,paused.status.resume!),/fingerprint|source/i)
})
test('resume rejects a byte change consisting only of a UTF-8 BOM',async()=>{
 const f=setup('session-json')
 for(const name of ['a.json','b.json'])copyFileSync('test/fixtures/goose/session-first-party.json',join(f.history,name))
 const first=await f.v2.run('owner','demo','goose',1)
 assert.equal(first.nextPosition,1)
 const path=join(f.history,'b.json')
 writeFileSync(path,Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),readFileSync(path)]))
 await assert.rejects(f.v2.run('owner','demo','goose',1,first.status.job,first.status.resume!),/fingerprint|source/i)
})
