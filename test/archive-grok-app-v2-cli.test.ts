import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'

const run=promisify(execFile),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
test('Grok App local history uses shared CLI and stdio MCP v2 catalog',async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-grok-app-cli-'))),archive=join(root,'archive'),history=join(root,'history'),config=join(root,'config.json')
 mkdirSync(archive,{mode:0o700});mkdirSync(history);mkdirSync(join(history,'sessions'));mkdirSync(join(history,'sessions','s1'))
 writeFileSync(join(history,'sessions_index.json'),JSON.stringify([{id:'s1',title:'A',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:01Z',archived:true}]))
 writeFileSync(join(history,'sessions','s1','messages.json'),JSON.stringify([{id:'u1',role:'user',content:'hello',createdAt:'2026-01-01T00:00:00Z'}]))
 writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['demo'],reader:['demo']},archive:{root:'archive',sources:{app:{project:'demo',kind:'grok-app-local',root:'history'}}}}))
 const call=async(principal:string,name:string,args:object)=>JSON.parse((await run(process.execPath,[cli,'call',config,principal,name,JSON.stringify(args)],{timeout:20000})).stdout)
 const client=new Client({name:'grok-app-test',version:'1'})
 try{
  assert.equal((await call('owner','export_v2_sources',{project:'demo'})).sources[0]?.kind,'grok-app-local')
  assert.equal((await call('owner','export_v2_run',{project:'demo',source:'app'})).status.state,'published')
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'reader'],stderr:'pipe'}))
  const listed=await client.callTool({name:'archive_v2_list',arguments:{project:'demo',source:'app'}})
  assert.equal((listed.structuredContent as {items:{id:string}[]}).items[0]?.id,'s1')
  assert.equal((await call('reader','archive_v2_records',{project:'demo',source:'app',conversation:'s1'})).items[0]?.role,'user')
 }finally{await client.close();rmSync(root,{recursive:true,force:true})}
})
