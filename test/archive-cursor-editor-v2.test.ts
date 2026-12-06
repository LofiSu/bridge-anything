import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {afterEach,it} from 'node:test'
import assert from 'node:assert/strict'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

const roots:string[]=[]
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'cursor-editor-')));roots.push(root)
 const db=new DatabaseSync(join(root,'state.vscdb'))
 db.exec('CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY,value TEXT)')
 const put=(key:string,value:unknown)=>db.prepare('INSERT INTO cursorDiskKV(key,value) VALUES(?,?)').run(key,JSON.stringify(value))
 put('composerData:chat-one',{composerId:'chat-one',name:'Editor chat',createdAt:1700000000000,lastUpdatedAt:1700000100000,fullConversationHeadersOnly:[{bubbleId:'bubble-one'},{bubbleId:'bubble-two'}],workspaceIdentifier:{uri:{fsPath:'/demo'}}})
 put('bubbleId:chat-one:bubble-one',{type:1,text:'<user_info>context</user_info><user_query>Write an editor</user_query>',createdAt:'2023-11-14T22:13:20Z'})
 put('bubbleId:chat-one:bubble-two',{type:2,text:'Editor ready',createdAt:'2023-11-14T22:13:21Z',input:'{"api_key":"editor-secret"}'})
 db.close()
 const archive=realpathSync(mkdtempSync(join(tmpdir(),'cursor-editor-archive-')));roots.push(archive)
 const grants={owner:['demo'],reader:['demo'],outsider:[]}
 const legacy=new ExportService(archive,grants,{editor:{project:'demo',kind:'cursor-editor-sqlite',root}})
 return {root,v2:new ExportV2Service(archive,legacy,grants)}
}

it('exports Cursor editor metadata and ordered bubbles through scoped offline queries',async()=>{
 const {v2}=fixture()
 assert.equal(v2.sources('owner','demo').sources[0]?.kind,'cursor-editor-sqlite')
 const done=await v2.run('owner','demo','editor')
 assert.equal(done.status.state,'published')
 const listed=await v2.query('reader','demo','editor',{type:'list'})
 assert.equal(listed.items[0]?.title,'Editor chat')
 const records=await v2.query('reader','demo','editor',{type:'records',conversation:'chat-one'})
 assert.deepEqual(records.items.map(item=>item.id),['bubble-one','bubble-two'])
 const content=await v2.query('reader','demo','editor',{type:'text',conversation:'chat-one',message:'bubble-one'})
 assert.equal(content.content,'Write an editor')
 const raw=await v2.query('reader','demo','editor',{type:'raw',conversation:'chat-one',message:'bubble-two'})
 assert.doesNotMatch(Buffer.from(raw.data,'base64').toString(),/editor-secret/)
 const gaps=await v2.query('owner','demo','editor',{type:'facts',job:done.status.job,kind:'missing'})
 assert.equal(gaps.items.some(item=>item.code==='cursor_editor_external_media_not_copied'),true)
 await assert.rejects(v2.query('outsider','demo','editor',{type:'list'}),/forbidden/)
})

it('isolates a bad editor composer and resumes to a healthy one',async()=>{
 const {root,v2}=fixture(),db=new DatabaseSync(join(root,'state.vscdb'))
 db.prepare('INSERT INTO cursorDiskKV(key,value) VALUES(?,?)').run('composerData:chat-two',JSON.stringify({composerId:'chat-two',name:'Good',fullConversationHeadersOnly:[{bubbleId:'valid'}]}))
 db.prepare('INSERT INTO cursorDiskKV(key,value) VALUES(?,?)').run('bubbleId:chat-two:valid',JSON.stringify({type:1,text:'Good question'}))
 db.prepare('DELETE FROM cursorDiskKV WHERE key=?').run('bubbleId:chat-one:bubble-two')
 db.close()
 const first=await v2.run('owner','demo','editor')
 assert.equal(first.status.state,'paused')
 const done=await v2.run('owner','demo','editor',1,first.status.job,first.status.resume!)
 const facts=await v2.query('owner','demo','editor',{type:'facts',job:done.status.job,kind:'failure'})
 assert.equal(facts.items.some(item=>item.code==='invalid_cursor_editor_session'),true)
 const listed=await v2.query('owner','demo','editor',{type:'list'})
 assert.deepEqual(listed.items.map(item=>item.id),['chat-two'])
 const records=await v2.query('owner','demo','editor',{type:'records',conversation:'chat-two'})
 assert.equal(records.items[0]?.timestamp,null)
})

it('rejects editor resume when the source database changes',async()=>{
 const {root,v2}=fixture(),db=new DatabaseSync(join(root,'state.vscdb'))
 db.prepare('INSERT INTO cursorDiskKV(key,value) VALUES(?,?)').run('composerData:chat-two',JSON.stringify({composerId:'chat-two',name:'Second',fullConversationHeadersOnly:[]}))
 db.close()
 const first=await v2.run('owner','demo','editor')
 assert.equal(first.status.state,'paused')
 const changed=new DatabaseSync(join(root,'state.vscdb'))
 changed.prepare('UPDATE cursorDiskKV SET value=? WHERE key=?').run(JSON.stringify({composerId:'chat-two',name:'Changed',fullConversationHeadersOnly:[]}), 'composerData:chat-two')
 changed.close()
 await assert.rejects(v2.run('owner','demo','editor',1,first.status.job,first.status.resume!),/fingerprint|source/i)
})
