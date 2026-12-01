import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
const run=promisify(execFile),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
test('configured Cline SDK source uses shared CLI and stdio MCP v2 tools',async()=>{
 const root=mkdtempSync(join(tmpdir(),'bridge-cline-cli-')),archive=join(root,'archive'),history=join(root,'history'),session=join(history,'s1'),config=join(root,'config.json')
 mkdirSync(archive,{mode:0o700});mkdirSync(history);mkdirSync(session)
 writeFileSync(join(session,'s1.json'),JSON.stringify({version:1,session_id:'s1'}))
 writeFileSync(join(session,'s1.messages.json'),JSON.stringify({version:1,sessionId:'s1',messages:[{id:'m1',role:'user',content:[{type:'text',text:'Cline needle'}]}]}))
 writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['demo'],reader:['demo']},archive:{root:'archive',sources:{cline:{project:'demo',kind:'cline-sdk',root:'history'}}}}))
 const call=async(principal:string,name:string,args:object)=>JSON.parse((await run(process.execPath,[cli,'call',config,principal,name,JSON.stringify(args)],{timeout:20000})).stdout)
 const client=new Client({name:'cline-test',version:'1'})
 try{
  const sources=await call('owner','export_v2_sources',{project:'demo'});assert.equal(sources.sources[0].kind,'cline-sdk')
  const exported=await call('owner','export_v2_run',{project:'demo',source:'cline'});assert.equal(exported.status.state,'published')
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'reader'],stderr:'pipe'}))
  const listed=await client.callTool({name:'archive_v2_list',arguments:{project:'demo',source:'cline'}})
  assert.equal((listed.structuredContent as {items:{id:string}[]}).items[0]?.id,'s1')
  const hit=await call('reader','archive_v2_search',{project:'demo',source:'cline',text:'needle'});assert.equal(hit.items[0]?.message,'m1')
 }finally{await client.close();rmSync(root,{recursive:true,force:true})}
})
