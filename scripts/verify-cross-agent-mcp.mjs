import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Bridge } from '../dist/core/bridge.js'

const [reasonix, command] = process.argv.slice(2)
if (![reasonix, command].every(path => path && isAbsolute(path))) {
  throw new Error('Usage: node scripts/verify-cross-agent-mcp.mjs <absolute reasonix> <absolute cmd>')
}
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const run=promisify(execFile)
const dir = mkdtempSync(join(tmpdir(), 'bridge-cross-agent-'))
const db = join(dir, 'bridge.sqlite')
const config = join(dir, 'bridge.json')
const grants={reasonix:['smoke'],commandcode:['smoke']}
const marker=randomUUID()
const memoryValue = 'handoff-' + randomUUID()
const taskPrompt = 'Complete the delegated fixture ' + randomUUID()
const taskResult = 'task-result-' + randomUUID()
const seen=new Map()
function tool(id, name, args) {
  return { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
    function: { name, arguments: JSON.stringify(args) } }] }
}
function outputText(message) {
  return typeof message.content === 'string' ? message.content : JSON.stringify(message.content)
}
const fixture=createServer(async(req,res)=>{
  if(req.method!=='POST'||req.url!=='/v1/chat/completions'){res.writeHead(404).end();return}
  const chunks=[]
  for await(const c of req)chunks.push(c)
  const input=JSON.parse(Buffer.concat(chunks).toString())
  const messages=input.messages
  const get=id=>messages.find(m=>m.role==='tool'&&m.tool_call_id===id)
  for(const id of ['r_memory', 'r_send', 'r_delegate', 'c_inbox', 'c_memory', 'c_reply', 'r_inbox', 'r_task']){
    const answer=get(id)
    if(answer) seen.set(id,outputText(answer))
  }
  const commandTurn=messages.some(m=>m.role==='user'&&outputText(m).includes('COMMAND_FIXTURE'))
  const readBack = messages.some(m => m.role === 'user' && outputText(m).includes('REASONIX_READ_BACK'))
  let delta={role:'assistant',content:'BRIDGE_DONE'}
  const workerTurn = messages.some(m => m.role === 'user' && outputText(m).includes(taskPrompt))
  if (workerTurn) {
    delta = { role: 'assistant', content: taskResult }
  } else if (readBack) {
    if (!get('r_inbox')) {
      delta = tool('r_inbox', 'use_capability', {
        action: 'call', capability_id: 'mcp-tool:bridge/inbox_list', arguments: { project: 'smoke' },
      })
    } else if (!get('r_task')) {
      const id = seen.get('r_delegate')?.match(/"id"\s*:\s*"([0-9a-f-]{36})"/i)?.[1]
      if (id) delta = tool('r_task', 'use_capability', {
        action: 'call', capability_id: 'mcp-tool:bridge/task_get', arguments: { id },
      })
    }
  } else if (!commandTurn && !get('r_memory')) {
    delta = tool('r_memory', 'use_capability', {
      action: 'call', capability_id: 'mcp-tool:bridge/memory_put',
      arguments: { project: 'smoke', key: 'handoff', value: memoryValue, expectedVersion: 0 },
    })
  } else if(!commandTurn && !get('r_send')){
    delta=tool('r_send','use_capability',{action:'call',capability_id:'mcp-tool:bridge/send_message',arguments:{project:'smoke',recipient:'commandcode',body:marker,key:'route'}})
  } else if (!commandTurn && !get('r_delegate')) {
    delta = tool('r_delegate', 'use_capability', {
      action: 'call', capability_id: 'mcp-tool:bridge/delegate_task',
      arguments: { project: 'smoke', target: 'commandcode', prompt: taskPrompt, key: 'delegate' },
    })
  } else if (commandTurn && !get('c_reply')) {
    const inbox=get('c_inbox')
    if (inbox && !get('c_memory')) {
      delta = tool('c_memory', 'mcp__bridge__memory_get', { project: 'smoke', key: 'handoff' })
    } else if (inbox) {
      const text=outputText(inbox)
      const id = text.match(/"id"\s*:\s*"([0-9a-f-]{36})"/i)?.[1]
      if (id && text.includes(marker) && outputText(get('c_memory')).includes(memoryValue)) {
        delta = tool('c_reply', 'mcp__bridge__reply', { id, body: 'reply-' + marker, key: 'reply' })
      }
    }else if(get('c_search')){
      if(outputText(get('c_search')).includes('mcp__bridge__inbox_list'))delta=tool('c_inbox','mcp__bridge__inbox_list',{project:'smoke'})
    }else{
      delta=tool('c_search','search_tools',{query:'select:mcp__bridge__inbox_list,mcp__bridge__memory_get,mcp__bridge__reply'})
    }
  }
  res.setHeader('content-type','text/event-stream')
  const id=randomUUID()
  for(const [content,finish_reason] of [[delta,null],[{},delta.tool_calls?'tool_calls':'stop']]){
    res.write('data: '+JSON.stringify({id,object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta:content,finish_reason}]})+'\n\n')
  }
  res.end('data: [DONE]\n\n')
})
let bridge
try{
  fixture.listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  const origin='http://127.0.0.1:'+fixture.address().port
  const reasonixProject = join(dir, 'reasonix')
  const commandProject = join(dir, 'cmd')
  const reasonixHome = join(dir, 'reasonix-home')
  const commandSettings = join(dir, 'cmd-home', '.commandcode')
  mkdirSync(reasonixProject)
  mkdirSync(join(commandProject, '.commandcode'), { recursive: true })
  mkdirSync(reasonixHome)
  mkdirSync(commandSettings, { recursive: true })
  for(const [cwd,principal] of [[reasonixProject,'reasonix'],[commandProject,'commandcode']]){
    await run('git',['init','-q',cwd])
    writeFileSync(join(cwd,'.mcp.json'),JSON.stringify({mcpServers:{bridge:{command:process.execPath,args:[cli,'mcp',config,principal]}}}))
  }
  writeFileSync(join(reasonixHome,'config.toml'),`default_model="fixture"
[[providers]]
name="fixture"
kind="openai"
base_url="${origin}/v1"
model="fixture"
api_key_env="REASONIX_FIXTURE_KEY"
[environment]
offline=true
`)
  writeFileSync(join(commandSettings,'providers.json'),JSON.stringify({provider:{fixture:{baseURL:origin+'/v1',api:'openai-completions',apiKey:false,models:{fixture:{}}}}}))
  writeFileSync(join(commandProject,'.commandcode','settings.json'),JSON.stringify({permissions:{allow:['mcp__bridge__inbox_list', 'mcp__bridge__memory_get', 'mcp__bridge__reply']}}))
  const commandOptions={cwd:commandProject,timeout:15000,env:{PATH:process.env.PATH,USERPROFILE:join(dir,'cmd-home'),DO_NOT_TRACK:'1',COMMANDCODE_SKIP_UPDATES:'1',COMMAND_CODE_API_KEY:'fixture',COMMANDCODE_API_URL:origin}}
  writeFileSync(config, JSON.stringify({ database: db, grants, commands: { commandcode: {
    command, cwd: commandProject, timeoutMs: 15_000,
    args: ['--local-only', '--model', 'fixture/fixture', '--print', '--plan', '--no-session',
      '--skip-onboarding', '--output-format', 'text'],
    inheritEnv: Object.keys(commandOptions.env),
  } } }), { mode: 0o600 })
  bridge = new Bridge(db, grants, ['commandcode'])
  const reasonixOptions={cwd:reasonixProject,timeout:15000,env:{PATH:process.env.PATH,HOME:process.env.HOME,REASONIX_HOME:reasonixHome,REASONIX_STATE_HOME:join(dir,'rstate'),REASONIX_CACHE_HOME:join(dir,'rcache'),REASONIX_FIXTURE_KEY:'fixture'}}
  await run(reasonix,['mcp','enable','bridge'],reasonixOptions)
  await run(reasonix,['run','--print','--permission-mode','dontAsk','--','REASONIX_FIXTURE'],reasonixOptions)
  const [sent]=bridge.inbox('commandcode','smoke')
  assert.equal(sent.sender,'reasonix')
  assert.equal(sent.body,marker)
  assert.ok(seen.get('r_send')?.includes(sent.id))
  assert.ok(seen.get('r_memory')?.includes(memoryValue))
  const pending=run(command,['--local-only','--model','fixture/fixture','--print','--permission-mode','dont-ask','--trust','--max-turns','7','--no-session','--skip-onboarding','--output-format','text'],commandOptions)
  pending.child.stdin.end('COMMAND_FIXTURE')
  await pending
  const inbox=bridge.inbox('reasonix','smoke')
  assert.equal(inbox.length,1)
  const [reply]=inbox
  assert.equal(reply.sender,'commandcode')
  assert.equal(reply.conversation,sent.conversation)
  assert.equal(reply.body,'reply-'+marker)
  assert.ok(seen.get('c_inbox')?.includes(sent.id))
  assert.ok(seen.get('c_reply')?.includes(reply.id))
  const memory = bridge.getMemory('commandcode', 'smoke', 'handoff')
  assert.equal(memory.value, memoryValue)
  assert.equal(memory.author, 'reasonix')
  assert.equal(memory.version, 1)
  assert.ok(seen.get('c_memory')?.includes(JSON.stringify(memory)))
  const taskId = seen.get('r_delegate')?.match(/"id"\s*:\s*"([0-9a-f-]{36})"/i)?.[1]
  assert.ok(taskId)
  const queued = bridge.taskStatus('reasonix', taskId)
  assert.equal(queued.status, 'queued')
  assert.equal(queued.target, 'commandcode')
  await run(process.execPath, [cli, 'worker', config, '--once'], commandOptions)
  const completed = bridge.taskStatus('reasonix', taskId)
  assert.equal(completed.status, 'succeeded')
  assert.equal(completed.result.trim(), taskResult)
  await run(reasonix, ['run', '--print', '--permission-mode', 'read-only', '--', 'REASONIX_READ_BACK'], reasonixOptions)
  assert.ok(seen.get('r_inbox')?.includes(reply.id))
  assert.ok(seen.get('r_inbox')?.includes(reply.body))
  assert.ok(seen.get('r_task')?.includes(taskId))
  assert.ok(seen.get('r_task')?.includes(taskResult))
  console.log('PASS Reasonix → Command Code → Reasonix through native MCP with shared memory, threaded replies and delegated tasks')
}finally{
  fixture.close()
  fixture.closeAllConnections()
  bridge?.close()
  rmSync(dir, { recursive: true, force: true })
}
