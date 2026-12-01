import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads'
import type { ArchiveCatalog } from './catalog.ts'
import type { CatalogAttachmentStore } from './catalog-attachments.ts'
import type { ChunkScope } from './chunk-store.ts'
import type { Conversation, ExistingAttachment, Fact, Message, Status } from './catalog-types.ts'
import { privateArchiveAncestors, privateArchiveDirectory, privateArchiveFile, sameArchiveInode, syncChunkDirectory } from './chunk-store-fs.ts'

const hash = (data:string|Uint8Array)=>createHash('sha256').update(data).digest('hex')
const invalid=()=>{throw new Error('unsafe archive projection')}
const maxOutputBytes=8*1024*1024*1024
const maxEntries=1_000_000
const basename=/^(?:raw\/[a-f0-9]{64}\.json|attachments\/[a-f0-9]{64}\.bin)$/
const json=(value:unknown)=>JSON.stringify(value)

export interface ProjectionManifest {
  version:1
  project:string
  source:string
  owner:string
  job:string
  revision:number
  completeness:'complete'|'partial'
  counts:{conversations:number;messages:number;failures:number;missing:number;attachments:number;rawRecords:number}
  rawProvenance:'published-catalog-token-stream; source-specific provenance remains in source metadata and facts'
  markdownText:'HTML-escaped; split or lone UTF-16 surrogates shown as \\uXXXX'
  files:Record<'conversations.jsonl'|'messages.jsonl'|'index.md'|'facts.jsonl'|'files.jsonl',{sha256:string;bytes:number}>
}
export interface ProjectionResult {path:string;manifest:ProjectionManifest;reused:boolean}

class Output {
  private fd:number
  private digest=createHash('sha256')
  bytes=0
  readonly path:string
  private readonly account:(n:number)=>void
  constructor(path:string,account:(n:number)=>void){this.path=path;this.account=account;this.fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600)}
  write(value:string|Uint8Array){const bytes=typeof value==='string'?Buffer.from(value):Buffer.from(value);this.account(bytes.length);let offset=0;while(offset<bytes.length)offset+=writeSync(this.fd,bytes,offset,bytes.length-offset);this.digest.update(bytes);this.bytes+=bytes.length}
  close(){if(this.fd<0)return;const fd=this.fd;let syncError:unknown;try{fsyncSync(fd)}catch(error){syncError=error}finally{this.fd=-1;try{closeSync(fd)}catch(error){if(!syncError)throw error}}if(syncError)throw syncError}
  result(){if(this.fd>=0)throw new Error('projection file is open');return{sha256:this.digest.digest('hex'),bytes:this.bytes}}
}
function display(value:string){let out='';for(const char of value){const unit=char.charCodeAt(0);out+=char==='&'?'&amp;':char==='<'?'&lt;':char==='>'?'&gt;':char==='"'?'&quot;':char.length===1&&unit>=0xd800&&unit<=0xdfff?`\\u${unit.toString(16).padStart(4,'0')}`:char}return out}
function heading(value:string){return display(value.replace(/[\r\n\t\u2028\u2029]+/g,' ').replace(/([\\`*_{}\[\]()#+.!|~-])/g,'\\$1'))}
function readSmall(path:string,max:number){const stat=privateArchiveFile(path,invalid)!;if(stat.size>max)invalid();const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{if(!sameArchiveInode(stat,fstatSync(fd)))invalid();return readFileSync(fd,'utf8')}finally{closeSync(fd)}}
function verifyFile(path:string,expected:{sha256:string;bytes:number}){
  const stat=privateArchiveFile(path,invalid)!
  if(stat.size!==expected.bytes||!Number.isSafeInteger(stat.size)||stat.size<0||stat.size>maxOutputBytes)invalid()
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW),digest=createHash('sha256'),buffer=Buffer.allocUnsafe(65536)
  try{const before=fstatSync(fd);if(!sameArchiveInode(stat,before))invalid();let offset=0;while(offset<stat.size){const n=readSync(fd,buffer,0,Math.min(buffer.length,stat.size-offset),offset);if(!n)invalid();digest.update(buffer.subarray(0,n));offset+=n}const after=fstatSync(fd);if(!sameArchiveInode(before,after)||before.mtimeMs!==after.mtimeMs||digest.digest('hex')!==expected.sha256)invalid()}
  finally{closeSync(fd)}
}
function verifyInventory(path:string,root:string){
  const stat=privateArchiveFile(path,invalid)!,fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW),buffer=Buffer.allocUnsafe(65536)
  try{
    if(!sameArchiveInode(stat,fstatSync(fd))||stat.size>maxOutputBytes)invalid()
    let offset=0,carry='',entries=0,rawRecords=0,attachments=0
    const line=(value:string)=>{if(!value)return;if(++entries>maxEntries||value.length>1024)invalid();const entry=JSON.parse(value) as {path:string;sha256:string;bytes:number};if(!basename.test(entry.path)||! /^[a-f0-9]{64}$/.test(entry.sha256)||!Number.isSafeInteger(entry.bytes)||entry.bytes<0)invalid();verifyFile(join(root,entry.path),entry);if(entry.path.startsWith('raw/'))rawRecords++;else attachments++}
    while(offset<stat.size){const n=readSync(fd,buffer,0,Math.min(buffer.length,stat.size-offset),offset);if(!n)invalid();offset+=n;const text=carry+buffer.toString('utf8',0,n);const parts=text.split('\n');carry=parts.pop()!;if(carry.length>1024)invalid();for(const part of parts)line(part)}
    if(carry)line(carry)
    const after=fstatSync(fd);if(!sameArchiveInode(stat,after)||stat.mtimeMs!==after.mtimeMs)invalid()
    return {rawRecords,attachments}
  }finally{closeSync(fd)}
}
function countLines(path:string,kind?:'facts'){
  const stat=privateArchiveFile(path,invalid)!,fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW),buffer=Buffer.allocUnsafe(65536)
  let offset=0,carry='',count=0,failures=0,missing=0,lastByte=-1
  const decoder=new StringDecoder('utf8')
  try{
    if(!sameArchiveInode(stat,fstatSync(fd)))invalid()
    while(offset<stat.size){const n=readSync(fd,buffer,0,Math.min(buffer.length,stat.size-offset),offset);if(!n)invalid();offset+=n;lastByte=buffer[n-1]!;if(!kind){for(let i=0;i<n;i++)if(buffer[i]===10)count++;continue}const parts=(carry+decoder.write(buffer.subarray(0,n))).split('\n');carry=parts.pop()!;if(carry.length>262144)invalid();for(const line of parts){if(!line)invalid();count++;if(!Number.isSafeInteger(count))invalid();const value=JSON.parse(line) as {kind?:string};if(value.kind==='failure')failures++;else if(value.kind==='missing')missing++;else invalid()}}
    if((!kind&&stat.size>0&&lastByte!==10)||(kind&&(decoder.end()||carry))||!Number.isSafeInteger(count)||!sameArchiveInode(stat,fstatSync(fd)))invalid()
    return{count,failures,missing}
  }finally{closeSync(fd)}
}
function verifyExisting(path:string,expected:{scope:ChunkScope;job:string;revision:number;status:Status}):ProjectionManifest{
  privateArchiveDirectory(path,invalid)
  privateArchiveDirectory(join(path,'raw'),invalid)
  privateArchiveDirectory(join(path,'attachments'),invalid)
  const manifest=JSON.parse(readSmall(join(path,'manifest.json'),32768)) as ProjectionManifest
  if(manifest.version!==1||manifest.project!==expected.scope.project||manifest.source!==expected.scope.source||manifest.owner!==expected.scope.principal||manifest.job!==expected.job||manifest.revision!==expected.revision)invalid()
  if(manifest.completeness!==expected.status.completeness||!manifest.counts)invalid()
  for(const key of ['conversations','messages','failures','missing'] as const)if(manifest.counts[key]!==expected.status.counts[key])invalid()
  for(const name of ['conversations.jsonl','messages.jsonl','index.md','facts.jsonl','files.jsonl'] as const){const entry=manifest.files?.[name];if(!entry||!Number.isSafeInteger(entry.bytes)||! /^[a-f0-9]{64}$/.test(entry.sha256))invalid();verifyFile(join(path,name),entry)}
  const inventory=verifyInventory(join(path,'files.jsonl'),path)
  if(manifest.counts.rawRecords!==inventory.rawRecords||manifest.counts.attachments!==inventory.attachments)invalid()
  if(countLines(join(path,'conversations.jsonl')).count!==manifest.counts.conversations||countLines(join(path,'messages.jsonl')).count!==manifest.counts.messages)invalid()
  const facts=countLines(join(path,'facts.jsonl'),'facts')
  if(facts.failures!==manifest.counts.failures||facts.missing!==manifest.counts.missing)invalid()
  return manifest
}
if(!isMainThread&&workerData?.archiveProjectionVerify){
  try{parentPort!.postMessage({manifest:verifyExisting(workerData.path,workerData.expected)})}
  catch(error){parentPort!.postMessage({error:error instanceof Error?error.message:'unsafe archive projection'})}
}
function verifyExistingAsync(path:string,expected:{scope:ChunkScope;job:string;revision:number;status:Status},signal?:AbortSignal):Promise<ProjectionManifest>{
  signal?.throwIfAborted()
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{archiveProjectionVerify:true,path,expected}})
    let settled=false
    const finish=(error?:Error,manifest?:ProjectionManifest)=>{if(settled)return;settled=true;signal?.removeEventListener('abort',abort);if(error)reject(error);else resolve(manifest!)}
    const abort=()=>{void worker.terminate();finish(signal?.reason instanceof Error?signal.reason:new Error('projection cancelled'))}
    signal?.addEventListener('abort',abort,{once:true})
    worker.once('message',(value:{error?:string;manifest?:ProjectionManifest})=>value.error?finish(new Error(value.error)):finish(undefined,value.manifest))
    worker.once('error',(error)=>finish(error))
    worker.once('exit',(code)=>{if(!settled)finish(new Error(`projection verifier exited ${code}`))})
    if(signal?.aborted)abort()
  })
}

/** A projection is an owner-scoped, derived snapshot of one published catalog revision. */
export class CatalogProjection {
  private readonly root:string
  private readonly catalog:ArchiveCatalog
  private readonly attachments:CatalogAttachmentStore
  private readonly authorize:(scope:Readonly<ChunkScope>)=>boolean
  constructor(root:string,catalog:ArchiveCatalog,attachments:CatalogAttachmentStore,authorize:(scope:Readonly<ChunkScope>)=>boolean){this.root=resolve(root);this.catalog=catalog;this.attachments=attachments;this.authorize=authorize}
  private check(scope:ChunkScope,signal?:AbortSignal){signal?.throwIfAborted();if(!this.authorize(scope))throw new Error('forbidden')}
  private location(scope:ChunkScope,job:string,revision:number){
    this.check(scope);privateArchiveAncestors(this.root,invalid);privateArchiveDirectory(this.root,invalid)
    let dir=this.root
    const dirs=[{path:dir,stat:lstatSync(dir)}]
    for(const part of [hash(scope.project),hash(scope.source),'v2','projections',hash(scope.principal),hash(job)]){dir=join(dir,part);privateArchiveDirectory(dir,invalid,true);dirs.push({path:dir,stat:lstatSync(dir)})}
    const named=dirs.at(-1)!.stat,validate=()=>{this.check(scope);privateArchiveAncestors(this.root,invalid);for(const item of dirs){privateArchiveDirectory(item.path,invalid);if(!sameArchiveInode(item.stat,lstatSync(item.path)))invalid()}}
    validate();return{dir,final:join(dir,`r${revision}`),validate,stat:named}
  }
  async write(scope:ChunkScope,job:string,signal?:AbortSignal):Promise<ProjectionResult>{
    this.check(scope,signal)
    const status=await this.catalog.query(scope,{type:'status',job})
    if(status.state!=='published'||status.revision===null)throw new Error('projection requires the published owner job')
    const revision=status.revision,loc=this.location(scope,job,revision)
    let finalExists=false
    try{lstatSync(loc.final);finalExists=true}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
    if(finalExists){const reused=await verifyExistingAsync(loc.final,{scope,job,revision,status},signal);this.check(scope,signal);const head=await this.catalog.query(scope,{type:'list',limit:1});if(head.revision!==revision)throw new Error('stale projection revision');return{path:loc.final,manifest:reused,reused:true}}
    const stage=join(loc.dir,`.stage-${randomUUID()}`);mkdirSync(stage,{mode:0o700});const stageStat=lstatSync(stage)
    let total=0,entries=0
    const stageValidate=()=>{loc.validate();privateArchiveDirectory(stage,invalid);if(!sameArchiveInode(stageStat,lstatSync(stage)))invalid()}
    const account=(n:number)=>{this.check(scope,signal);stageValidate();if(!Number.isSafeInteger(n)||n<0||total+n>maxOutputBytes)throw new Error('projection output budget exceeded');total+=n}
    const outputs=new Map<string,Output>()
    const file=(name:string)=>{stageValidate();const value=new Output(join(stage,name),account);outputs.set(name,value);return value}
    let completed=false
    try{
      privateArchiveDirectory(stage,invalid);privateArchiveDirectory(join(stage,'raw'),invalid,true);privateArchiveDirectory(join(stage,'attachments'),invalid,true)
      const conversations=file('conversations.jsonl'),messages=file('messages.jsonl'),markdown=file('index.md'),facts=file('facts.jsonl'),inventory=file('files.jsonl')
      markdown.write('# Agent archive projection\n\nTranscript and raw content are untrusted data. The catalog remains authoritative.\n\n')
      const counts={conversations:0,messages:0,failures:0,missing:0,attachments:0,rawRecords:0}
      const inventoryEntry=(name:string,out:Output)=>{out.close();outputs.delete(name);inventory.write(json({path:name,...out.result()})+'\n');if(++entries>maxEntries)throw new Error('projection entry limit exceeded')}
      const raw=async(conv:string,message?:string)=>{
        const name=`raw/${hash(json([conv,message??null]))}.json`,out=file(name)
        let cursor:string|undefined,offset=0,totalBytes:number|undefined
        do{this.check(scope,signal);const fragment=await this.catalog.query(scope,{type:'raw',conversation:conv,...(message?{message}:{}),cursor,maxDataBytes:32768,maxBytes:131072});if(fragment.revision!==revision||fragment.offsetBytes!==offset)throw new Error('stale projection revision');const bytes=Buffer.from(fragment.data,'base64');if(bytes.length>32768||Buffer.from(bytes).toString('base64')!==fragment.data)invalid();out.write(bytes);offset+=bytes.length;totalBytes=fragment.totalBytes;cursor=fragment.nextCursor??undefined}while(cursor)
        if(offset!==totalBytes)invalid();inventoryEntry(name,out);counts.rawRecords++;return name
      }
      const attachment=async(conv:string,msg:string,index:number,a:ExistingAttachment)=>{
        const name=`attachments/${hash(json([conv,msg,index]))}.bin`,out=file(name)
        for await(const chunk of this.attachments.read(scope,a,signal)){this.check(scope,signal);out.write(chunk)}
        if(out.bytes!==a.size)invalid()
        out.close();outputs.delete(name);const result=out.result();if(result.sha256!==a.sha256)invalid();inventory.write(json({path:name,...result})+'\n');if(++entries>maxEntries)throw new Error('projection entry limit exceeded');counts.attachments++
        return name
      }
      let convCursor:string|undefined
      do{
        this.check(scope,signal)
        const page=await this.catalog.query(scope,{type:'list',limit:20,maxBytes:262144,cursor:convCursor});if(page.revision!==revision)throw new Error('stale projection revision')
        for(const conv of page.items as readonly Conversation[]){
          this.check(scope,signal);counts.conversations++
          const rawPath=conv.raw?await raw(conv.id):null
          conversations.write(json({id:conv.id,title:conv.title,messageCount:conv.messageCount,sourceMessageCount:conv.sourceMessageCount??null,retainedMessageCount:conv.retainedMessageCount??null,rawPath})+'\n')
          markdown.write(`## ${heading(conv.title)}\n\nSource conversation: ${heading(conv.id)}\n\n`)
          let recordCursor:string|undefined
          do{
            const records=await this.catalog.query(scope,{type:'records',conversation:conv.id,limit:20,maxBytes:262144,cursor:recordCursor});if(records.revision!==revision)throw new Error('stale projection revision')
            for(const msg of records.items as readonly Message[]){
              this.check(scope,signal);counts.messages++
              const msgRaw=msg.raw?await raw(conv.id,msg.id):null
              const media=[] as Array<ExistingAttachment&{path:string}>
              for(let i=0;i<msg.attachments.length;i++){const a=msg.attachments[i]!;media.push({...a,path:await attachment(conv.id,msg.id,i,a)})}
              messages.write(`{"conversation":${json(conv.id)},"id":${json(msg.id)},"role":${json(msg.role)},"timestamp":${json(msg.timestamp)},"inLatestSource":${json(msg.inLatestSource??null)},"content":"`)
              markdown.write(`### ${heading(msg.role)} — ${heading(msg.timestamp??'unknown time')}\n\n<pre>`)
              let textCursor:string|undefined,textOffset=0,textTotal:number|undefined
              do{const fragment=await this.catalog.query(scope,{type:'text',conversation:conv.id,message:msg.id,cursor:textCursor,maxCodeUnits:16384,maxBytes:131072});if(fragment.revision!==revision||fragment.offsetCodeUnits!==textOffset)throw new Error('stale projection revision');messages.write(json(fragment.content).slice(1,-1));markdown.write(display(fragment.content));textOffset+=fragment.content.length;textTotal=fragment.totalCodeUnits;textCursor=fragment.nextCursor??undefined}while(textCursor)
              if(textOffset!==textTotal)invalid()
              messages.write(`","rawPath":${json(msgRaw)},"attachments":${json(media)}}\n`)
              markdown.write('</pre>\n\n')
              if(msgRaw)markdown.write(`[Raw record](${msgRaw})\n\n`)
              for(const a of media)markdown.write(`<a href="${a.path}">Attachment ${display(a.fileName)}</a> (${a.size} bytes, SHA-256 ${a.sha256})\n\n`)
            }
            recordCursor=records.nextCursor??undefined
          }while(recordCursor)
        }
        convCursor=page.nextCursor??undefined
      }while(convCursor)
      for(const kind of ['failure','missing'] as const){let cursor:string|undefined;do{const page=await this.catalog.query(scope,{type:'facts',job,kind,limit:50,maxBytes:262144,cursor});for(const fact of page.items as readonly Fact[]){facts.write(json({kind,...fact})+'\n');counts[kind==='failure'?'failures':'missing']++}cursor=page.nextCursor??undefined}while(cursor)}
      for(const key of ['conversations','messages','failures','missing'] as const)if(counts[key]!==status.counts[key])throw new Error('projection catalog counts changed')
      for(const out of outputs.values())out.close()
      const files={} as ProjectionManifest['files']
      for(const name of ['conversations.jsonl','messages.jsonl','index.md','facts.jsonl','files.jsonl'] as const)files[name]=outputs.get(name)!.result()
      const manifest:ProjectionManifest={version:1,project:scope.project,source:scope.source,owner:scope.principal,job,revision,completeness:status.completeness==='complete'?'complete':'partial',counts,rawProvenance:'published-catalog-token-stream; source-specific provenance remains in source metadata and facts',markdownText:'HTML-escaped; split or lone UTF-16 surrogates shown as \\uXXXX',files}
      const manifestFile=file('manifest.json');manifestFile.write(json(manifest)+'\n');manifestFile.close()
      const finalStatus=await this.catalog.query(scope,{type:'status',job}),finalHead=await this.catalog.query(scope,{type:'list',limit:1});if(finalStatus.state!=='published'||finalStatus.revision!==revision||finalHead.revision!==revision)throw new Error('stale projection revision')
      this.check(scope,signal);loc.validate();if(!sameArchiveInode(stageStat,lstatSync(stage)))invalid()
      syncChunkDirectory(stage,stageStat)
      try{renameSync(stage,loc.final)}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST'&& (error as NodeJS.ErrnoException).code!=='ENOTEMPTY')throw error;const existing=await verifyExistingAsync(loc.final,{scope,job,revision,status},signal);return{path:loc.final,manifest:existing,reused:true}}
      syncChunkDirectory(loc.dir,loc.stat);loc.validate();completed=true
      return{path:loc.final,manifest,reused:false}
    }finally{for(const out of outputs.values())try{out.close()}catch{}if(!completed)try{if(sameArchiveInode(stageStat,lstatSync(stage)))rmSync(stage,{recursive:true,force:true})}catch{}}
  }
}
