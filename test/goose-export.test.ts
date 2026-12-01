import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, copyFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { goosePage } from '../src/archive/goose.ts'

test('pinned first-party Session JSON and legacy JSONL preserve native messages', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'goose-native-')))
  try {
    copyFileSync('test/fixtures/goose/session-first-party.json', join(root, 'session.json'))
    copyFileSync('test/fixtures/goose/legacy-first-party.jsonl', join(root, 'authoritative.jsonl'))
    const page = await goosePage(root, 'fixture', 5, undefined, { format: 'session-json' })
    assert.equal(page.conversations[0]?.messages.length, 5)
    assert.equal(page.conversations[0]?.messages[0]?.content, 'hello')
    assert.equal(page.conversations[0]?.messages[4]?.role, 'user')
    const legacy = await goosePage(root, 'fixture', 5, undefined, { format: 'legacy-jsonl' })
    assert.equal(legacy.conversations[0]?.messages.length, 2)
    assert.match(legacy.conversations[0]!.id, /^authoritative#file:/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync, mkdirSync, readdirSync, symlinkSync, statSync, chmodSync } from 'node:fs'
import { ExportService } from '../src/archive/export.ts'
import { nativeFiles, readNative } from '../src/archive/native.ts'
import { spawnSync } from 'node:child_process'

const hash = (input: string | Buffer) => createHash('sha256').update(input).digest('hex')
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), 'goose-native-')))
const message = (id: string | null = 'msg', content: unknown[] = [{ type:'text',text:'hello' }]) => ({ id,role:'user',created:1767225600,content,metadata:{ userVisible:false,agentVisible:false,compactionSummary:true } })
const session = (records = [message()]) => ({ id:'session',name:'native',created_at:'2026-01-01T00:00:00.123Z',conversation:records })
// Exact schema18 field projection from pinned session_manager.rs create_schema;
// these synthetic rows are distinct from first-party fixture constants above.
const ddl = `CREATE TABLE schema_version(version INTEGER); INSERT INTO schema_version VALUES(18);
CREATE TABLE sessions(id TEXT PRIMARY KEY,name TEXT,description TEXT,user_set_name BOOLEAN,session_type TEXT,working_dir TEXT,created_at TIMESTAMP,updated_at TIMESTAMP,extension_data TEXT,total_tokens INTEGER,input_tokens INTEGER,output_tokens INTEGER,cache_read_tokens INTEGER,cache_write_tokens INTEGER,accumulated_total_tokens INTEGER,accumulated_input_tokens INTEGER,accumulated_output_tokens INTEGER,accumulated_cache_read_tokens INTEGER,accumulated_cache_write_tokens INTEGER,accumulated_cost REAL,schedule_id TEXT,recipe_json TEXT,user_recipe_values_json TEXT,provider_name TEXT,model_config_json TEXT,goose_mode TEXT,archived_at TIMESTAMP,project_id TEXT,parent_session_id TEXT,system_prompt_override TEXT,system_prompt_extras_json TEXT,container_id TEXT);
CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,message_id TEXT,session_id TEXT REFERENCES sessions(id),role TEXT,content_json TEXT,created_timestamp INTEGER,timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,tokens INTEGER,metadata_json TEXT);`
function database(root: string) {
  const db = new DatabaseSync(join(root,'sessions.db'))
  db.exec(ddl)
  return db
}
function insert(db: DatabaseSync, id: string, records = [message()]) {
  db.prepare('INSERT INTO sessions(id,name,session_type,archived_at,extension_data,model_config_json) VALUES(?,?,?,?,?,?)').run(id,'title','hidden','2026-01-01','{}','{}')
  for (const row of records) db.prepare('INSERT INTO messages(message_id,session_id,role,content_json,created_timestamp,metadata_json) VALUES(?,?,?,?,?,?)').run(row.id,id,row.role,JSON.stringify(row.content),row.created,JSON.stringify(row.metadata))
}

test('first-party fixtures retain exact pinned bytes and hashes', () => {
  assert.equal(hash(readFileSync('test/fixtures/goose/session-first-party.json')),'2946ebfa7d325a94ed28b1ea531597d3437d2667952ba272a15a1cd5a80a1b8f')
  assert.equal(hash(readFileSync('test/fixtures/goose/legacy-first-party.jsonl')),'844d932d04bacc2b7c4a892f8024654a02892f77c4cebd403816949401cfa91f')
})

test('synthetic schema18 WAL preserves physical ordering, unknown roles, timestamp precision, and source bytes', async () => {
  const root=temp(), temporary=temp(), db=database(root)
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0')
    insert(db,'opaque Ω',[{ ...message('late'),created:1767225601 },{ ...message('first'),role:'unknown',created:1767225600 },{ ...message('second'),created:1767225600 }])
    const before = ['sessions.db','sessions.db-wal','sessions.db-shm'].map(name=>[hash(readFileSync(join(root,name))),statSync(join(root,name)).mode])
    const page=await goosePage(root,'source',5,undefined,{ temporaryRoot:temporary })
    assert.deepEqual(page.errors,[])
    assert.equal(page.conversations[0]?.id,'opaque Ω')
    assert.deepEqual(page.conversations[0]?.messages.map(row=>row.id),['first','second','late'])
    assert.equal(page.conversations[0]?.messages[0]?.role,'unknown')
    assert.equal(page.conversations[0]?.messages[0]?.timestamp,'2026-01-01T00:00:00.000Z')
    assert.deepEqual(['sessions.db','sessions.db-wal','sessions.db-shm'].map(name=>[hash(readFileSync(join(root,name))),statSync(join(root,name)).mode]),before)
    assert.deepEqual(readdirSync(temporary),[])
  } finally { db.close();rmSync(root,{recursive:true,force:true});rmSync(temporary,{recursive:true,force:true}) }
})

test('file formats are exclusive and bind root, format, revision and inventory into cursors', async () => {
  const root=temp(), other=temp()
  try {
    for (const name of ['a.json','b.json']) writeFileSync(join(root,name),JSON.stringify(session()))
    writeFileSync(join(root,'wrong.jsonl'),'malformed')
    const first=await goosePage(root,'source',1,undefined,{format:'session-json'})
    assert.equal(first.total,2); assert.ok(first.nextCursor)
    assert.equal((await goosePage(root,'source',1,first.nextCursor!,{format:'session-json'})).conversations.length,1)
    await assert.rejects(goosePage(root,'source',1,first.nextCursor!,{format:'legacy-jsonl'}),/cursor/)
    await assert.rejects(goosePage(other,'source',1,first.nextCursor!,{format:'session-json'}),/cursor/)
    writeFileSync(join(root,'a.json'),JSON.stringify(session([message('changed')])))
    await assert.rejects(goosePage(root,'source',1,first.nextCursor!,{format:'session-json'}),/cursor/)
    await assert.rejects(goosePage(root,'source'),/snapshot/)
    assert.throws(()=>nativeFiles(root,'goose'),/asynchronous/)
    assert.throws(()=>readNative(root,join(root,'a.json'),'goose'),/asynchronous/)
  } finally { rmSync(root,{recursive:true,force:true});rmSync(other,{recursive:true,force:true}) }
})

test('sanitized native structures preserve tools, media, literal strings and all metadata without opaque credential shadows', async () => {
  const root=temp(), archive=temp()
  try {
    const literal='{"api_key":"literal-transcript-control"}'
    const value={ ...session([message(null,[{type:'text',text:literal},{type:'toolRequest',id:'pair',toolCall:{status:'success',value:{name:'tool',arguments:{api_key:'CANARY_TOOL',safe:'yes',function:{arguments:literal}}}}},{type:'toolResponse',id:'pair',toolResult:{status:'success',value:{content:[{type:'text',text:'result'}],api_key:'CANARY_RESULT'}}},{type:'image',data:'not-downloaded',mimeType:'image/png',uri:'file:///never-read'},{type:'future',authorization:'CANARY_UNKNOWN'}])]), model_config:{max_tokens:100,env:{innocent:'CANARY_ENV'},endpoint:'CANARY_ENDPOINT',token_count:10,token_usage:{api:'CANARY_USAGE',count:4}},extension_data:{headers:{innocent:'CANARY_HEADERS'}},recipe:{client:{agentKey:'CANARY_AGENT'}},user_recipe_values:{baseUrl:'CANARY_URL'} }
    writeFileSync(join(root,'a.json'),JSON.stringify(value))
    const page=await goosePage(root,'source',5,undefined,{format:'session-json'})
    assert.deepEqual(page.errors,[])
    const serialized=JSON.stringify(page)
    assert.doesNotMatch(serialized,/CANARY_/)
    assert.match(serialized,/literal-transcript-control/)
    assert.match(serialized,/not-downloaded/)
    assert.match(serialized,/compactionSummary/)
    assert.equal((page.conversations[0]?.raw as any).session.created_at,'2026-01-01T00:00:00.123Z')
    const service=new ExportService(archive,{owner:['p']},{g:{project:'p',kind:'goose',root,gooseFormat:'session-json'}})
    await assert.rejects(service.exportPage('stranger','p','g'),/forbidden/)
    assert.throws(()=>service.run('owner','p','g'),/asynchronous/)
    const exported=await service.exportPage('owner','p','g')
    assert.equal(exported.exported.length,1)
    assert.equal(exported.attachments.supported,false)
    const id=exported.exported[0]!.id
    assert.equal(service.read('owner','p','g',id).messageCount,1)
    assert.equal(service.search('owner','p','g','literal-transcript-control').matches.length,1)
    function inspect(path:string) { for (const name of readdirSync(path)) {const child=join(path,name);if(statSync(child).isDirectory())inspect(child);else assert.doesNotMatch(readFileSync(child,'utf8'),/CANARY_/)} }
    inspect(archive)
  } finally {rmSync(root,{recursive:true,force:true});rmSync(archive,{recursive:true,force:true})}
})

test('native missing and duplicate IDs never drop rows; middle insertion and removal preserve retained membership', async()=>{
  const root=temp(), archive=temp()
  try {
    const a=message(null,[{type:'text',text:'missing a'}]), b=message(null,[{type:'text',text:'missing b'}])
    writeFileSync(join(root,'a.json'),JSON.stringify(session([message('dup'),a,message('dup'),b])))
    const service=new ExportService(archive,{o:['p']},{g:{project:'p',kind:'goose',root,gooseFormat:'session-json'}})
    const first=await service.exportPage('o','p','g'), id=first.exported[0]!.id
    const previous=service.read('o','p','g',id).messages
    assert.equal(new Set(previous.map(row=>row.id)).size,4)
    await service.exportPage('o','p','g')
    assert.equal(service.read('o','p','g',id).messageCount,4)
    writeFileSync(join(root,'a.json'),JSON.stringify(session([message('dup'),message('new'),a,message('dup')])))
    await service.exportPage('o','p','g')
    const after=service.read('o','p','g',id)
    assert.equal(after.messageCount,5)
    assert.equal(after.sourceMessageCount,4)
    assert.equal(after.retainedMessageCount,1)
    assert.deepEqual(after.messages.slice(0,4).map(row=>row.content),['hello','hello','missing a','hello'])
    assert.equal(after.messages.find(row=>row.content==='missing a')!.id,previous.find(row=>row.content==='missing a')!.id)
  } finally {rmSync(root,{recursive:true,force:true});rmSync(archive,{recursive:true,force:true})}
})

test('unsafe files, ancestors, limits, malformed records and cancellation fail closed',async()=>{
  const root=temp(), parent=temp()
  try {
    writeFileSync(join(root,'a.json'),'{bad')
    assert.deepEqual((await goosePage(root,'s',5,undefined,{format:'session-json'})).errors,[{file:'a.json',code:'invalid_source'}])
    writeFileSync(join(root,'a.json'),JSON.stringify(session([{...message(),created:1.5}])))
    assert.equal((await goosePage(root,'s',5,undefined,{format:'session-json'})).errors[0]?.code,'invalid_source')
    writeFileSync(join(root,'a.json'),' '.repeat(32*1024**2+1))
    assert.equal((await goosePage(root,'s',5,undefined,{format:'session-json'})).errors[0]?.code,'source_limit_exceeded')
    symlinkSync(root,join(parent,'linked'))
    await assert.rejects(goosePage(join(parent,'linked'),'s',5,undefined,{format:'session-json'}),/unsafe/)
    mkdirSync(join(root,'nested'));symlinkSync(join(root,'a.json'),join(root,'nested','link.json'))
    await assert.rejects(goosePage(root,'s',5,undefined,{format:'session-json'}),/unsafe/)
    await assert.rejects(goosePage(root,'s',11),/limit/)
    await assert.rejects(goosePage(root,'s',5,undefined,{signal:AbortSignal.abort()}),/cancelled/)
    assert.throws(()=>new ExportService(root,{o:['p']},{g:{project:'p',kind:'goose',root:join(root,'nested')}}),/overlap/)
  }finally{rmSync(root,{recursive:true,force:true});rmSync(parent,{recursive:true,force:true})}
})

test('SQLite rejects unsupported/missing schemas and isolates malformed cells and invalid identities',async()=>{
  const root=temp(), temporary=temp(), db=database(root)
  try {
    insert(db,'a-good')
    insert(db,'b-malformed')
    db.prepare('UPDATE messages SET metadata_json=? WHERE session_id=?').run('{"api_key":"CANARY_MALFORMED"','b-malformed')
    insert(db,'c-nul\0suffix')
    const page=await goosePage(root,'s',5,undefined,{temporaryRoot:temporary})
    assert.deepEqual(page.conversations.map(row=>row.id),['a-good'])
    assert.equal(page.errors.length,2)
    assert.doesNotMatch(JSON.stringify(page),/CANARY_MALFORMED/)
    assert.deepEqual(readdirSync(temporary),[])
    db.exec('UPDATE schema_version SET version=19')
    await assert.rejects(goosePage(root,'s',5,undefined,{temporaryRoot:temporary}),/schema version/)
    db.exec('UPDATE schema_version SET version=18; ALTER TABLE messages DROP COLUMN metadata_json')
    await assert.rejects(goosePage(root,'s',5,undefined,{temporaryRoot:temporary}),/columns/)
    assert.deepEqual(readdirSync(temporary),[])
  }finally{db.close();rmSync(root,{recursive:true,force:true});rmSync(temporary,{recursive:true,force:true})}
})

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'

test('three configured formats export through CLI/MCP and remain list/read/searchable with sources offline',async()=>{
  const root=temp(), history=join(root,'history'), config=join(root,'bridge.json')
  mkdirSync(history)
  mkdirSync(join(root,'archive'));chmodSync(join(root,'archive'),0o700)
  const json=join(history,'json'), legacy=join(history,'legacy'), sql=join(history,'sql')
  for(const path of [json,legacy,sql])mkdirSync(path)
  writeFileSync(join(json,'session.json'),JSON.stringify(session()))
  copyFileSync('test/fixtures/goose/legacy-first-party.jsonl',join(legacy,'legacy.jsonl'))
  const db=database(sql); insert(db,'native');db.close()
  const sources={json:{kind:'goose',project:'p',root:json,gooseFormat:'session-json'},legacy:{kind:'goose',project:'p',root:legacy,gooseFormat:'legacy-jsonl'},sql:{kind:'goose',project:'p',root:sql}}
  writeFileSync(config,JSON.stringify({database:join(root,'runtime.db'),grants:{owner:['p'],outsider:['other']},archive:{root:join(root,'archive'),sources}}))
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
  function call(principal:string, tool:string,args:object) {
    const result=spawnSync(process.execPath,[cli,'call',config,principal,tool,JSON.stringify(args)],{encoding:'utf8',timeout:20000})
    assert.equal(result.status,0,result.stderr)
    return JSON.parse(result.stdout)
  }
  const client=new Client({name:'goose-fixture',version:'1'})
  try {
    const discovered=call('owner','export_sources',{project:'p'})
    assert.equal(discovered.sources.length,3)
    const ids:Record<string,string>={}
    for(const source of Object.keys(sources)){
      const page=call('owner','export_run',{project:'p',source})
      assert.deepEqual(page.errors,[])
      ids[source]=page.exported[0].id
    }
    const denied=spawnSync(process.execPath,[cli,'call',config,'outsider','export_run',JSON.stringify({project:'p',source:'json'})],{encoding:'utf8'})
    assert.notEqual(denied.status,0);assert.match(denied.stderr,/forbidden/)
    const pathInjection=spawnSync(process.execPath,[cli,'call',config,'owner','export_run',JSON.stringify({project:'p',source:'json',root:'/unselected',gooseFormat:'sqlite'})],{encoding:'utf8'})
    assert.equal(pathInjection.status,0,pathInjection.stderr)
    assert.equal(JSON.parse(pathInjection.stdout).exported[0].id,ids.json) // extra keys never become operator configuration
    rmSync(history,{recursive:true})
    await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'owner'],stderr:'pipe'}))
    for(const source of Object.keys(sources)){
      const result=await client.callTool({name:'archive_read',arguments:{project:'p',source,id:ids[source]}})
      assert.equal(result.isError,undefined)
      assert.ok((result.structuredContent as any).messages.length>0)
      assert.equal(call('owner','archive_list',{project:'p',source}).conversations.length,1)
      assert.ok(call('owner','archive_search',{project:'p',source,query:source==='legacy'?'Hello':'hello'}).matches.length>0)
    }
    writeFileSync(config,JSON.stringify({database:join(root,'runtime.db'),grants:{owner:['p']},archive:{root:join(root,'archive'),sources:{bad:{...sources.json,gooseFormat:'guess'}}}}))
    const invalid=spawnSync(process.execPath,[cli,'tools',config,'owner'],{encoding:'utf8'})
    assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/gooseFormat/)
  }finally{await client.close();rmSync(root,{recursive:true,force:true})}
})

test('SQLite strict UTF8, BLOB and NUL identities cannot alias rows; schema and source mutations leave no snapshots',async()=>{
  const root=temp(), temporary=temp(), db=database(root)
  db.exec('PRAGMA foreign_keys=OFF')
  try{
    insert(db,'valid',[message('ok')])
    insert(db,'bad',[message('bad')])
    db.exec("UPDATE messages SET message_id=CAST(X'80' AS TEXT) WHERE session_id='bad'")
    let page=await goosePage(root,'s',5,undefined,{temporaryRoot:temporary})
    assert.deepEqual(page.conversations.map(row=>row.id),['valid'])
    assert.equal(page.errors[0]?.code,'invalid_source')
    db.exec("UPDATE messages SET message_id='bad', session_id=CAST(X'76616C696400737566666978' AS TEXT) WHERE session_id='bad'")
    await assert.rejects(goosePage(root,'s',5,undefined,{temporaryRoot:temporary}),/orphan/)
    db.exec("UPDATE messages SET session_id='bad'; UPDATE sessions SET id=X'626164' WHERE id='bad'")
    await assert.rejects(goosePage(root,'s',5,undefined,{temporaryRoot:temporary}),/identity/)
    db.exec("DELETE FROM messages; DELETE FROM sessions")
    insert(db,'valid')
    let mutated=false
    await assert.rejects(goosePage(root,'s',5,undefined,{temporaryRoot:temporary,maxAttempts:1,onProgress:()=>{if(!mutated){mutated=true;db.exec("UPDATE sessions SET name='changed'")}}}),/changed/)
    assert.deepEqual(readdirSync(temporary),[])
    await assert.rejects(goosePage(root,'s',5,undefined,{temporaryRoot:temporary,onProgress:()=>{throw new Error('injected failure')}}),/snapshot/)
    assert.deepEqual(readdirSync(temporary),[])
    const controller=new AbortController()
    await assert.rejects(goosePage(root,'s',5,undefined,{temporaryRoot:temporary,signal:controller.signal,onProgress:()=>controller.abort()}),/cancelled/)
    assert.deepEqual(readdirSync(temporary),[])
  }finally{db.close();rmSync(root,{recursive:true,force:true});rmSync(temporary,{recursive:true,force:true})}
})
