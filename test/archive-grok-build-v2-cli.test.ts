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
test('Grok Build native history uses shared CLI and stdio MCP v2 tools',async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-grok-build-cli-'))),archive=join(root,'archive'),history=join(root,'history'),config=join(root,'config.json')
 mkdirSync(archive,{mode:0o700});mkdirSync(join(history,'sessions','cwd','session'),{recursive:true})
 const dir=join(history,'sessions','cwd','session')
 writeFileSync(join(dir,'summary.json'),JSON.stringify({info:{id:'session',cwd:'/synthetic'},generated_title:'CLI history'}))
 writeFileSync(join(dir,'updates.jsonl'),JSON.stringify({timestamp:1767225600,method:'session/update',params:{sessionId:'session',update:{sessionUpdate:'user_message_chunk',content:{type:'text',text:'Grok Build needle'}}}})+'\n')
 writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['demo'],reader:['demo']},archive:{root:'archive',sources:{grok:{project:'demo',kind:'grok-build',root:'history'}}}}))
 const call=async(principal:string,name:string,args:object)=>JSON.parse((await run(process.execPath,[cli,'call',config,principal,name,JSON.stringify(args)],{timeout:20000})).stdout)
 const client=new Client({name:'grok-build-test',version:'1'})
 try{
  assert.equal((await call('owner','export_v2_sources',{project:'demo'})).sources[0].kind,'grok-build')
  assert.equal((await call('owner','export_v2_run',{project:'demo',source:'grok'})).status.state,'published')
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'reader'],stderr:'pipe'}))
  const listed=await client.callTool({name:'archive_v2_list',arguments:{project:'demo',source:'grok'}})
  assert.equal((listed.structuredContent as {items:{id:string}[]}).items[0]?.id,'cwd/session')
  assert.equal((await call('reader','archive_v2_search',{project:'demo',source:'grok',text:'needle'})).items[0]?.message,'line:1')
 }finally{await client.close();rmSync(root,{recursive:true,force:true})}
})
