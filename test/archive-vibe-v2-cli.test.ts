import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'

const run=promisify(execFile),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
test('Vibe physical sessions use shared CLI and stdio MCP offline queries',async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-vibe-cli-'))),archive=join(root,'archive'),history=join(root,'history'),session=join(history,'session_2026_uuid'),config=join(root,'config.json')
 mkdirSync(archive,{mode:0o700});mkdirSync(history,{mode:0o700});mkdirSync(session,{mode:0o700})
 writeFileSync(join(session,'meta.json'),JSON.stringify({session_id:'uuid',title:'Vibe title',total_messages:1}))
 writeFileSync(join(session,'messages.jsonl'),JSON.stringify({role:'user',message_id:'m1',content:'Vibe CLI needle'})+'\n')
 writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['demo'],reader:['demo']},archive:{root:'archive',sources:{vibe:{project:'demo',kind:'vibe-legacy-folder',root:'history'}}}}))
 const call=async(principal:string,name:string,args:object)=>JSON.parse((await run(process.execPath,[cli,'call',config,principal,name,JSON.stringify(args)],{timeout:20000})).stdout)
 const client=new Client({name:'vibe-test',version:'1'})
 try{
  assert.equal((await call('owner','export_v2_sources',{project:'demo'})).sources[0].kind,'vibe-legacy-folder')
  assert.equal((await call('owner','export_v2_run',{project:'demo',source:'vibe'})).status.state,'published')
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'reader'],stderr:'pipe'}))
  const listed=await client.callTool({name:'archive_v2_list',arguments:{project:'demo',source:'vibe'}})
  assert.equal((listed.structuredContent as {items:{id:string}[]}).items.length,1)
  assert.equal((await call('reader','archive_v2_search',{project:'demo',source:'vibe',text:'needle'})).items[0]?.message,'m1')
 }finally{await client.close();rmSync(root,{recursive:true,force:true})}
})
