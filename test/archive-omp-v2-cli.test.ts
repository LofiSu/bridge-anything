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
test('configured OMP source uses shared CLI and stdio MCP v2 tools',async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-omp-cli-'))),archive=join(root,'archive'),history=join(root,'history'),config=join(root,'config.json')
 mkdirSync(archive,{mode:0o700});mkdirSync(history)
 const records=[{type:'session',version:3,id:'omp',timestamp:'2026-01-01T00:00:00Z',cwd:'/synthetic'},
  {type:'message',id:'m1',parentId:null,timestamp:'2026-01-01T00:00:00Z',message:{role:'user',content:'OMP needle'}}]
 writeFileSync(join(history,'s.jsonl'),records.map(x=>JSON.stringify(x)).join('\n')+'\n')
 writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['demo'],reader:['demo']},archive:{root:'archive',sources:{omp:{project:'demo',kind:'omp',root:'history'}}}}))
 const call=async(principal:string,name:string,args:object)=>JSON.parse((await run(process.execPath,[cli,'call',config,principal,name,JSON.stringify(args)],{timeout:20000})).stdout)
 const client=new Client({name:'omp-test',version:'1'})
 try{
  assert.equal((await call('owner','export_v2_sources',{project:'demo'})).sources[0].kind,'omp')
  assert.equal((await call('owner','export_v2_run',{project:'demo',source:'omp'})).status.state,'published')
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'reader'],stderr:'pipe'}))
  const listed=await client.callTool({name:'archive_v2_list',arguments:{project:'demo',source:'omp'}})
  assert.equal((listed.structuredContent as {items:{id:string}[]}).items[0]?.id.startsWith('omp#file:'),true)
  assert.equal((await call('reader','archive_v2_search',{project:'demo',source:'omp',text:'needle'})).items[0]?.message,'m1')
 }finally{await client.close();rmSync(root,{recursive:true,force:true})}
})
