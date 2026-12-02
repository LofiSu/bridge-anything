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
test('saved Crush show JSON uses shared CLI and stdio MCP archive queries',async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-crush-cli-'))),archive=join(root,'archive'),history=join(root,'history'),config=join(root,'config.json')
 mkdirSync(archive,{mode:0o700});mkdirSync(history)
 const body={meta:{id:'display',uuid:'crush-uuid',title:'Crush session'},messages:[{id:'m1',role:'user',created:'2026-01-01T00:00:00Z',parts:[{type:'text',text:'Crush CLI needle'}]}]}
 writeFileSync(join(history,'export.json'),JSON.stringify(body))
 writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['demo'],reader:['demo']},archive:{root:'archive',sources:{crush:{project:'demo',kind:'crush-show-json',root:'history'}}}}))
 const call=async(principal:string,name:string,args:object)=>JSON.parse((await run(process.execPath,[cli,'call',config,principal,name,JSON.stringify(args)],{timeout:20000})).stdout)
 const client=new Client({name:'crush-show-test',version:'1'})
 try{
  assert.equal((await call('owner','export_v2_sources',{project:'demo'})).sources[0].kind,'crush-show-json')
  assert.equal((await call('owner','export_v2_run',{project:'demo',source:'crush'})).status.state,'published')
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'reader'],stderr:'pipe'}))
  const listed=await client.callTool({name:'archive_v2_list',arguments:{project:'demo',source:'crush'}})
  assert.equal((listed.structuredContent as {items:{id:string}[]}).items.length,1)
  assert.equal((await call('reader','archive_v2_search',{project:'demo',source:'crush',text:'needle'})).items[0]?.message,'m1')
 }finally{await client.close();rmSync(root,{recursive:true,force:true})}
})
