import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {copyFileSync,mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'

const run=promisify(execFile),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url))
test('Goose file export uses shared CLI and stdio MCP v2 catalog',async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-goose-v2-cli-'))),archive=join(root,'archive'),history=join(root,'history'),config=join(root,'config.json')
 mkdirSync(archive,{mode:0o700});mkdirSync(history)
 copyFileSync('test/fixtures/goose/session-first-party.json',join(history,'session.json'))
 writeFileSync(config,JSON.stringify({database:'bridge.sqlite',grants:{owner:['demo'],reader:['demo']},archive:{root:'archive',sources:{goose:{project:'demo',kind:'goose',root:'history',gooseFormat:'session-json'}}}}))
 const call=async(principal:string,name:string,args:object)=>JSON.parse((await run(process.execPath,[cli,'call',config,principal,name,JSON.stringify(args)],{timeout:20000})).stdout)
 const client=new Client({name:'goose-v2-test',version:'1'})
 try{
  const sources=await call('owner','export_v2_sources',{project:'demo'});assert.equal(sources.sources[0]?.kind,'goose')
  const exported=await call('owner','export_v2_run',{project:'demo',source:'goose'});assert.equal(exported.status.state,'published')
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp',config,'reader'],stderr:'pipe'}))
  const listed=await client.callTool({name:'archive_v2_list',arguments:{project:'demo',source:'goose'}})
  assert.equal((listed.structuredContent as {items:{id:string}[]}).items.length,1)
  const id=(listed.structuredContent as {items:{id:string}[]}).items[0]!.id
  const records=await call('reader','archive_v2_records',{project:'demo',source:'goose',conversation:id})
  assert.equal(records.items.length,5)
 }finally{await client.close();rmSync(root,{recursive:true,force:true})}
})
