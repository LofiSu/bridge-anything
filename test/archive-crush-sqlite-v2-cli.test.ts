import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'

const run=promisify(execFile),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
test('Crush SQLite source works through shared CLI export and MCP offline query',async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-crush-sqlite-cli-'))),archive=join(root,'archive'),history=join(root,'history'),config=join(root,'config.json')
 mkdirSync(archive,{mode:0o700});mkdirSync(history,{mode:0o700})
 const db=new DatabaseSync(join(history,'crush.db'))
 db.exec('CREATE TABLE sessions(id TEXT PRIMARY KEY,parent_session_id TEXT,title TEXT,message_count INTEGER,prompt_tokens INTEGER,completion_tokens INTEGER,cost REAL,updated_at INTEGER,created_at INTEGER); CREATE TABLE messages(id TEXT PRIMARY KEY,session_id TEXT,role TEXT,parts TEXT,model TEXT,created_at INTEGER,updated_at INTEGER,finished_at INTEGER)')
 db.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?)').run('uuid',null,'Native Crush',1,0,0,0,1700000000,1700000000)
 db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?)').run('m1','uuid','user',JSON.stringify([{type:'text',data:{text:'SQLite needle'}}]),null,1700000000,1700000000,null)
 db.close()
 writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['demo'],reader:['demo']},archive:{root:'archive',sources:{crush:{project:'demo',kind:'crush-sqlite-snapshot',root:'history'}}}}))
 const call=async(principal:string,name:string,args:object)=>JSON.parse((await run(process.execPath,[cli,'call',config,principal,name,JSON.stringify(args)],{timeout:20000})).stdout)
 const client=new Client({name:'crush-sqlite-test',version:'1'})
 try{
  assert.equal((await call('owner','export_v2_sources',{project:'demo'})).sources[0].kind,'crush-sqlite-snapshot')
  assert.equal((await call('owner','export_v2_run',{project:'demo',source:'crush'})).status.state,'published')
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'reader'],stderr:'pipe'}))
  const listed=await client.callTool({name:'archive_v2_list',arguments:{project:'demo',source:'crush'}})
  assert.equal((listed.structuredContent as {items:{id:string}[]}).items.length,1)
  assert.equal((await call('reader','archive_v2_search',{project:'demo',source:'crush',text:'needle'})).items[0]?.message,'m1')
 }finally{await client.close();rmSync(root,{recursive:true,force:true})}
})
