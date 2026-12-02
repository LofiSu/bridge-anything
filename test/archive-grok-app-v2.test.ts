import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,realpathSync,readFileSync,renameSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'
import {grokAppInventory} from '../src/archive/catalog-grok-app-producer.ts'

function setup(){
 const base=realpathSync(mkdtempSync(join(tmpdir(),'bridge-grok-app-'))),archive=join(base,'archive'),history=join(base,'history')
 mkdirSync(archive,{mode:0o700});mkdirSync(history,{mode:0o700});mkdirSync(join(history,'sessions'))
 const grants={owner:['demo'],reader:['demo'],outsider:[]},legacy=new ExportService(archive,grants,{app:{project:'demo',kind:'grok-app-local',root:history}})
 return {archive,history,legacy,grants,v2:new ExportV2Service(archive,legacy,grants)}
}
function session(history:string,id:string,archived=false){
 const dir=join(history,'sessions',id);mkdirSync(dir)
 writeFileSync(join(dir,'messages.json'),JSON.stringify([
  {id:'u1',role:'user',content:'hello',thought:null,createdAt:'2026-01-01T00:00:00Z',isError:false,attachments:[{path:'/private/unapproved.png',name:'photo',isDir:false}]},
  {id:'a1',role:'assistant',content:'world',thought:'private reasoning',createdAt:'2026-01-01T00:00:01Z',marker:'context_compact'}]))
 return {id,title:`Chat ${id}`,projectId:null,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:01Z',archived,pinned:false}
}
test('explicit Grok App source archives indexed and archived sessions without following media paths',async()=>{
 const f=setup(),first=session(f.history,'s1'),second=session(f.history,'s2',true)
 writeFileSync(join(f.history,'sessions_index.json'),JSON.stringify([first,second]))
 assert.equal(f.v2.sources('owner','demo').sources[0]?.kind,'grok-app-local')
 const page=await f.v2.run('owner','demo','app',1);assert.equal(page.nextPosition,1)
 const done=await f.v2.run('owner','demo','app',1,page.status.job,page.status.resume!);assert.equal(done.status.state,'published')
 assert.equal(done.status.completeness,'partial')
 const list=await f.v2.query('reader','demo','app',{type:'list'});assert.deepEqual(list.items.map(x=>x.id),['s1','s2'])
 const records=await f.v2.query('reader','demo','app',{type:'records',conversation:'s1'});assert.deepEqual(records.items.map(x=>x.role),['user','assistant'])
 const raw=await f.v2.query('reader','demo','app',{type:'raw',conversation:'s1'});assert.match(Buffer.from(raw.data,'base64').toString(),/unapproved.png/)
 const missing=await f.v2.query('owner','demo','app',{type:'facts',job:done.status.job,kind:'missing'});assert.equal(missing.items[0]?.code,'grok_app_attachment_paths_not_authorized')
 await assert.rejects(f.v2.query('outsider','demo','app',{type:'list'}),/forbidden/)
 assert.equal((await new ExportV2Service(f.archive,f.legacy,f.grants).query('reader','demo','app',{type:'list'})).items.length,2)
})
test('Grok App resume rejects journal byte mutation and symlinked files',async()=>{
 const f=setup(),a=session(f.history,'a'),b=session(f.history,'b')
 writeFileSync(join(f.history,'sessions_index.json'),JSON.stringify([a,b]))
 const page=await f.v2.run('owner','demo','app',1)
 const target=join(f.history,'sessions','b','messages.json');writeFileSync(target,Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),readFileSync(target)]))
 await assert.rejects(f.v2.run('owner','demo','app',1,page.status.job,page.status.resume!),/fingerprint|source/i)
 const g=setup(),row=session(g.history,'a');writeFileSync(join(g.history,'sessions_index.json'),JSON.stringify([row]))
 const actual=join(g.history,'sessions','a','messages.json');const outside=join(g.history,'outside.json');writeFileSync(outside,readFileSync(actual));
 const {unlinkSync}=await import('node:fs');unlinkSync(actual);symlinkSync(outside,actual)
 await assert.rejects(g.v2.run('owner','demo','app'),/unsafe|link/i)
})
test('Grok App corrupt journal records explicit failure',async()=>{
 const f=setup(),row=session(f.history,'a');writeFileSync(join(f.history,'sessions_index.json'),JSON.stringify([row]));writeFileSync(join(f.history,'sessions','a','messages.json'),'{bad')
 const result=await f.v2.run('owner','demo','app')
 assert.equal(result.status.completeness,'partial')
 assert.equal((await f.v2.query('owner','demo','app',{type:'facts',job:result.status.job,kind:'failure'})).items[0]?.code,'invalid_grok_app_journal')
})
test('indexed session with journal still being created reports a per-session failure',async()=>{
 const f=setup(),ready=session(f.history,'a')
 const pending={id:'b',title:'Pending',createdAt:ready.createdAt,updatedAt:ready.updatedAt}
 writeFileSync(join(f.history,'sessions_index.json'),JSON.stringify([ready,pending]))
 const result=await f.v2.run('owner','demo','app',2)
 assert.equal(result.status.state,'published')
 assert.equal((await f.v2.query('owner','demo','app',{type:'list'})).items.length,1)
 assert.equal((await f.v2.query('owner','demo','app',{type:'facts',job:result.status.job,kind:'failure'})).items[0]?.code,'missing_grok_app_journal')
})
test('overlong role is a journal failure and an ancestor link is rejected',async()=>{
 const f=setup(),row=session(f.history,'a')
 writeFileSync(join(f.history,'sessions_index.json'),JSON.stringify([row]))
 const journal=join(f.history,'sessions','a','messages.json')
 writeFileSync(journal,JSON.stringify([{id:'u',role:'x'.repeat(257),content:'text',createdAt:'2026-01-01T00:00:00Z'}]))
 const result=await f.v2.run('owner','demo','app')
 assert.equal((await f.v2.query('owner','demo','app',{type:'facts',job:result.status.job,kind:'failure'})).items[0]?.code,'invalid_grok_app_journal')
 const g=setup(),meta=session(g.history,'a');writeFileSync(join(g.history,'sessions_index.json'),JSON.stringify([meta]))
 const parent=join(g.history,'sessions','a'),moved=join(g.history,'a-moved')
 renameSync(parent,moved);symlinkSync(moved,parent)
 await assert.rejects(g.v2.run('owner','demo','app'),/unsafe|link/i)
})
test('a FIFO journal is rejected without waiting for a writer', {skip:process.platform==='win32'},()=>{
 const f=setup(),row=session(f.history,'pipe')
 writeFileSync(join(f.history,'sessions_index.json'),JSON.stringify([row]))
 const journal=join(f.history,'sessions','pipe','messages.json')
 unlinkSync(journal);execFileSync('mkfifo',[journal])
 const started=Date.now()
 assert.throws(()=>grokAppInventory(f.history),/unsafe Grok App inventory/)
 assert.ok(Date.now()-started<5000)
})
test('invalid role and raw key become per-session facts without losing valid history',async()=>{
 const f=setup(),good=session(f.history,'a'),badRaw=session(f.history,'b'),badRole=session(f.history,'c')
 writeFileSync(join(f.history,'sessions_index.json'),JSON.stringify([good,badRaw,badRole]))
 writeFileSync(join(f.history,'sessions','b','messages.json'),JSON.stringify([{id:'u',role:'user',content:'text',createdAt:'2026-01-01T00:00:00Z',['x'.repeat(4097)]:'value'}]))
 writeFileSync(join(f.history,'sessions','c','messages.json'),JSON.stringify([{id:'u',role:'user\0',content:'text',createdAt:'2026-01-01T00:00:00Z'}]))
 const result=await f.v2.run('owner','demo','app',3)
 assert.equal(result.status.state,'published')
 assert.deepEqual((await f.v2.query('owner','demo','app',{type:'list'})).items.map(item=>item.id),['a'])
 const facts=await f.v2.query('owner','demo','app',{type:'facts',job:result.status.job,kind:'failure'})
 assert.deepEqual(new Set(facts.items.map(item=>item.code)),new Set(['invalid_grok_app_raw','invalid_grok_app_journal']))
})
