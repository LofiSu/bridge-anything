import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { ArchiveStore } from '../src/archive/store.ts'
import { ExportService } from '../src/archive/export.ts'
const mode = { messageSemantics: 'snapshot-retain' as const }
const message = (id: string) => ({ id, role: 'user', content: `needle ${id}`, timestamp: null })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'archive-order-')); chmodSync(root, 0o700)
  const store = new ArchiveStore(root, { owner: ['p'] })
  const save = (ids: string[], options?: typeof mode) => store.save('owner', 'p', 's', { id: 'c', title: 'c', messages: ids.map(message), raw: { order: ids } }, options)
  return { root, store, save, close: () => rmSync(root, { recursive: true, force: true }) }
}
test('snapshot preserves incoming order and explicit membership through restart and portable views; delta remains union', () => {
 const f = fixture()
 try {
  f.save(['a', 'b', 'c']); assert.deepEqual(f.save(['d']).messages.map(m=>m.id), ['a','b','c','d'])
  const saved = f.save(['x','c','y','a'], mode)
  assert.deepEqual(saved.messages.map(m=>m.id), ['x','c','y','a','b','d'])
  assert.deepEqual(saved.sourceMessageIds, ['x','c','y','a'])
  assert.deepEqual(f.save(['a','y','c','x'], mode).messages.map(m=>m.id), ['a','y','c','x','b','d'])
  const reopened = new ArchiveStore(f.root, {owner:['p']})
  assert.deepEqual(reopened.read('owner','p','s','c').sourceMessageIds,['a','y','c','x'])
  assert.deepEqual(reopened.list('owner','p','s').conversations[0], {id:'c',title:'c',messageCount:6,sourceMessageCount:4,retainedMessageCount:2})
  assert.deepEqual(reopened.search('owner','p','s','needle').matches.map(m=>m.inLatestSource),[true,true,true,true,false,false])
  const dir=join(f.root,readdirSync(f.root)[0]); const source=join(dir,readdirSync(dir)[0])
  const md=readdirSync(source).find(n=>/^[a-f0-9]{64}\.md$/.test(n))!
  assert.match(readFileSync(join(source,md),'utf8'),/Latest source[\s\S]*Retained history[\s\S]*archive order/)
  const jsonl=readFileSync(join(source,md.replace(/md$/,'jsonl')),'utf8').trim().split('\n').map(s=>JSON.parse(s))
  assert.deepEqual(jsonl.map(m=>m.inLatestSource),[true,true,true,true,false,false])
  assert.deepEqual(jsonl.map(m=>m.id),['a','y','c','x','b','d'])
  const markdown=readFileSync(join(source,md),'utf8')
  const positions=['a','y','c','x','b','d'].map(id=>markdown.indexOf(`needle ${id}`))
  assert.deepEqual([...positions].sort((a,b)=>a-b),positions)
  assert.match(readFileSync(join(source,'index.md'),'utf8'),/4 latest source, 2 retained history/)
  assert.match(readFileSync(join(source,'AGENTS.md'),'utf8'),/not native chronology/)
  assert.deepEqual(JSON.parse(readFileSync(join(source,md.replace(/md$/,'json')),'utf8')),{order:['a','y','c','x']})
  assert.deepEqual(f.save([], mode).sourceMessageIds,[])
  assert.match(readFileSync(join(source,md),'utf8'),/Latest source \(0 messages\)/)
  assert.equal(f.store.list('owner','p','s').conversations[0].retainedMessageCount,6)
  assert.equal(f.save(['z']).sourceMessageIds,undefined)
  assert.ok(!('sourceMessageCount' in f.store.list('owner','p','s').conversations[0]))
  assert.ok(!('sourceMessageIds' in JSON.parse(readFileSync(join(source,'archive.json'),'utf8')).conversations[0]))
  assert.equal(f.store.search('owner','p','s','needle').matches[0].inLatestSource,undefined)
 } finally {f.close()}
})
test('membership cannot be forged, persisted invalid membership and invalid modes fail', () => {
 const f=fixture()
 try {
  const forged={id:'c',title:'c',messages:[message('a')],sourceMessageIds:['fake']}
  assert.deepEqual(f.store.save('owner','p','s',forged,mode).sourceMessageIds,['a'])
  assert.equal(f.store.save('owner','p','s',forged).sourceMessageIds,undefined)
  for (const invalid of ['bad', null, false]) {
   assert.throws(()=>f.store.save('owner','p','s',forged,{messageSemantics:invalid as 'delta'}),/semantics/)
  }
  const p=join(f.root,readdirSync(f.root)[0]); const file=join(p,readdirSync(p)[0],'archive.json')
  const value=JSON.parse(readFileSync(file,'utf8'))
  for(const ids of [['a','a'],['missing']]) {
   value.conversations[0].sourceMessageIds=ids; writeFileSync(file,JSON.stringify(value))
   assert.throws(()=>f.store.read('owner','p','s','c'))
  }
 } finally {f.close()}
})
test('Pi complete refresh selects snapshots; bounded offline reads expose flags and reject stale cursors', () => {
 const root=mkdtempSync(join(tmpdir(),'pi-order-')); const archive=join(root,'archive'); const history=join(root,'history')
 mkdirSync(archive,{mode:0o700}); mkdirSync(history)
 try {
  const service=new ExportService(archive,{owner:['p']},{pi:{project:'p',kind:'pi',root:history}})
  const session=(ids:string[])=>writeFileSync(join(history,'s.jsonl'),[{type:'session',version:3,id:'s'},...ids.map(id=>({type:'message',id,message:{role:'user',content:`needle ${id}`}}))].map(x=>JSON.stringify(x)).join('\n'))
  session(['a','b','c']); const id=service.run('owner','p','pi').exported[0].id
  const cursor=service.read('owner','p','pi',id,1).nextCursor!
  session(['a','x','c']); assert.deepEqual(service.run('owner','p','pi').errors,[])
  assert.throws(()=>service.read('owner','p','pi',id,1,cursor),/cursor/)
  rmSync(history,{recursive:true})
  const page=service.read('owner','p','pi',id)
  assert.deepEqual(page.messages.map(m=>m.id),['a','x','c','b'])
  assert.deepEqual(page.messages.map(m=>m.inLatestSource),[true,true,true,false])
  assert.equal(page.sourceMessageCount,3); assert.equal(page.retainedMessageCount,1)
  assert.ok(!('sourceMessageIds' in page))
  assert.deepEqual(service.search('owner','p','pi','needle').matches.map(m=>m.inLatestSource),[true,true,true,false])
  assert.throws(()=>service.read('other','p','pi',id),/forbidden/)
 } finally {rmSync(root,{recursive:true,force:true})}
})
test('snapshot retention keeps omitted attachment records and unchanged retries, but never unions edited associations', async () => {
 const f=fixture()
 try {
  const attachment=await f.store.attachment('owner','p','s','file',async(offset,length)=>({totalSize:3,bytes:Buffer.from('abc').subarray(offset,offset+length)}))
  const attached={...message('a'),attachments:[{...attachment,id:'file',fileName:'a.bin'}]}
  f.store.save('owner','p','s',{id:'c',title:'c',messages:[attached,message('b')]},mode)
  assert.deepEqual(f.save(['b'],mode).messages[1].attachments,attached.attachments)
  assert.equal(f.store.search('owner','p','s','a').matches[0].inLatestSource,false)
  assert.deepEqual(f.save(['a'],mode).messages[0].attachments,attached.attachments)
  const edited=f.store.save('owner','p','s',{id:'c',title:'c',messages:[{...message('a'),content:'edited'}]},mode)
  assert.equal(edited.messages[0].attachments,undefined)
  f.store.save('owner','p','s',{id:'c',title:'c',messages:[attached]},mode)
  assert.deepEqual(f.store.save('owner','p','s',{id:'c',title:'c',messages:[{...message('a'),attachments:[]}]},mode).messages[0].attachments,[])
 } finally {f.close()}
})
test('membership flags participate in bounded read and search byte accounting', () => {
 const root=mkdtempSync(join(tmpdir(),'byte-order-')); const archive=join(root,'archive'); mkdirSync(archive,{mode:0o700})
 try {
  const source={project:'p',kind:'pi' as const,root:join(root,'offline')}
  const service=new ExportService(archive,{owner:['p']},{pi:source})
  // The source key is public configuration hashing, not a private service hook.
  const key=`pi:${createHash('sha256').update(JSON.stringify(source)).digest('hex')}`
  const store=new ArchiveStore(archive,{owner:['p']})
  const base=message('a'); const size=Buffer.byteLength(JSON.stringify(base))
  const large={...base,content:'x'.repeat(262144-size+base.content.length)}
  store.save('owner','p',key,{id:'c',title:'c',messages:[large]})
  assert.equal(service.read('owner','p','pi','c').messages.length,1)
  store.save('owner','p',key,{id:'c',title:'c',messages:[large]},mode)
  assert.throws(()=>service.read('owner','p','pi','c'),/result limit/)
  const wrapped=Buffer.byteLength(JSON.stringify([{conversationId:'c',message:base}]))
  const searchLarge={...base,content:'x'.repeat(262144-wrapped+base.content.length)}
  store.save('owner','p',key,{id:'c',title:'c',messages:[searchLarge]})
  assert.equal(service.search('owner','p','pi','x').matches.length,1)
  store.save('owner','p',key,{id:'c',title:'c',messages:[searchLarge]},mode)
  assert.throws(()=>service.search('owner','p','pi','x'),/result limit/)
 } finally {rmSync(root,{recursive:true,force:true})}
})
