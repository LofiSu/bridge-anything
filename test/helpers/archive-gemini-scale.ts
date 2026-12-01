import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync,mkdirSync,rmSync,createReadStream,linkSync,realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExportService } from '../../src/archive/export.ts'
import { ExportV2Service } from '../../src/archive/export-v2.ts'

const fixture='/private/tmp/gemini-export-pinned-evidence/memory-tests/large-chat-session.json'
const fixtureSha='78908b3159fd6662d25a0430da9b89d1b041ce5a123839680420b0df5b99af41'
const expectedIds='a9fca99cf121db5833ed074835bf9f011f62f5a12e9fdee54af4332387901978'
const expectedText='5a88dce2cf93a8950dbc418273c3aa1bbfb603236415c4033244320efce78df8'
const root=realpathSync(mkdtempSync(join(tmpdir(),'bridge-gemini-scale-'))),archive=join(root,'archive')
mkdirSync(archive,{mode:0o700})
const fixtureRoot=join(root,'chats')
mkdirSync(fixtureRoot)
linkSync(fixture,join(fixtureRoot,'session-2026-01-01T00-00-12345678.json'))
let peak=0
const timer=setInterval(()=>{peak=Math.max(peak,process.memoryUsage().heapUsed)},50)
try{
 const sourceHash=createHash('sha256')
 for await(const chunk of createReadStream(fixture,{highWaterMark:65536}))sourceHash.update(chunk)
 assert.equal(sourceHash.digest('hex'),fixtureSha)
 const grants={alice:['demo']},sources={gemini:{project:'demo',kind:'gemini-cli' as const,root:fixtureRoot}}
 const legacy=new ExportService(archive,grants,sources),v2=new ExportV2Service(archive,legacy,grants)
 const run=await v2.run('alice','demo','gemini',1)
 assert.equal(run.status.state,'published')
 const listed=await v2.query('alice','demo','gemini',{type:'list'})
 assert.equal(listed.items.length,1)
 const conversation=listed.items[0]!
 assert.equal(conversation.messageCount,1472)
 const idHash=createHash('sha256'),textHash=createHash('sha256')
 let cursor:string|undefined,records=0,textPages=0
 do{
  const page=await v2.query('alice','demo','gemini',{type:'records',conversation:conversation.id,limit:100,cursor})
  for(const message of page.items){
   idHash.update(message.id);idHash.update('\0');records++
   let textCursor:string|undefined
   do{
    const frag=await v2.query('alice','demo','gemini',{type:'text',conversation:conversation.id,message:message.id,cursor:textCursor,maxCodeUnits:16384})
    textHash.update(Buffer.from(frag.content,'utf16le'));textPages++
    textCursor=frag.nextCursor??undefined
   }while(textCursor)
  }
  cursor=page.nextCursor??undefined
 }while(cursor)
 assert.equal(records,1472)
 assert.equal(idHash.digest('hex'),expectedIds)
 assert.equal(textHash.digest('hex'),expectedText)
 let rawCursor:string|undefined,rawPages=0,rawBytes=0
 const rawHash=createHash('sha256')
 do{
  const fragment=await v2.query('alice','demo','gemini',{type:'raw',conversation:conversation.id,cursor:rawCursor,maxDataBytes:65536})
  const bytes=Buffer.from(fragment.data,'base64');rawHash.update(bytes);rawBytes+=bytes.length;rawPages++
  rawCursor=fragment.nextCursor??undefined
 }while(rawCursor)
 const scope={principal:'alice',project:'demo',source:legacy.configuredSource('alice','demo','gemini').key}
 assert.equal(rawHash.digest('hex'),v2.chunks.stat(scope,conversation.raw!).sha256)
 console.log('GEMINI_SCALE_EVIDENCE',JSON.stringify({fixtureBytes:56434129,messages:records,textPages,rawPages,rawBytes,peakHeapBytes:peak,heapLimitMiB:96,revision:listed.revision,completeness:run.status.completeness}))
}finally{clearInterval(timer);rmSync(root,{recursive:true,force:true})}
