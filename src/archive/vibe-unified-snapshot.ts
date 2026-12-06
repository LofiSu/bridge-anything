import {createHash} from 'node:crypto'
import {constants, closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync} from 'node:zlib'

type ObjectValue=Record<string,unknown>
const sha=(data:Buffer)=>createHash('sha256').update(data).digest('hex')
const plain=(value:unknown):ObjectValue=>{if(value===null||typeof value!=='object'||Array.isArray(value))throw new Error('invalid Vibe Unified document');return value as ObjectValue}
const string=(value:unknown)=>{if(typeof value!=='string'||!value)throw new Error('invalid Vibe Unified string');return value}
const sequence=(value:unknown)=>{if(!Number.isSafeInteger(value)||(value as number)<0)throw new Error('invalid Vibe Unified sequence');return value as number}
const digest=(value:unknown)=>{const v=string(value);if(!/^[a-f0-9]{64}$/.test(v))throw new Error('invalid Vibe Unified digest');return v}
const fileName=(value:unknown)=>{const v=string(value);if(v==='.'||v==='..'||v.includes('/')||v.includes('\\')||v.includes('\0'))throw new Error('invalid Vibe Unified path');return v}
const decode=(data:Buffer)=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)
const journalTypes=new Set(['command_reserved','core_input','action_intent','action_result','process_operation_dispatched','process_state_changed','process_notification_submitted','callback_registered','callback_resolved','receipt_succeeded','receipt_failed','projection_advanced','projection_delta','session_relocated'])

/** Open with O_NOFOLLOW and pin the inode, length and modification time. */
function readFile(parent:string,name:string,max=16*1024*1024):Buffer{
 const path=join(parent,fileName(name)),before=lstatSync(path)
 if(!before.isFile()||before.isSymbolicLink()||before.size>max)throw new Error('unsafe Vibe Unified file')
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{const opened=fstatSync(fd);if(opened.dev!==before.dev||opened.ino!==before.ino||opened.size!==before.size)throw new Error('Vibe Unified file changed')
  const data=Buffer.alloc(opened.size);for(let offset=0;offset<data.length;){const count=readSync(fd,data,offset,data.length-offset,offset);if(count===0)throw new Error('Vibe Unified file changed');offset+=count}
  const after=fstatSync(fd),named=lstatSync(path)
  if(after.dev!==opened.dev||after.ino!==opened.ino||after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||named.dev!==opened.dev||named.ino!==opened.ino)throw new Error('Vibe Unified file changed')
  return data
 }finally{closeSync(fd)}
}
function jsonDocument(data:Buffer):ObjectValue{if(!data.length||data.at(-1)!==10)throw new Error('Vibe Unified document is not terminated');return plain(JSON.parse(decode(data.subarray(0,-1))))}
function privateDirectory(path:string){const stat=lstatSync(path);if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o077)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw new Error('unsafe Vibe Unified directory')}
function chunkBody(root:string,key:string):Buffer{
 const base=join(root,'chunks');privateDirectory(base)
 let body:Buffer
 try{const zipped=readFile(base,`${key}.json.gz`,16*1024*1024);body=gunzipSync(zipped,{maxOutputLength:16*1024*1024})}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;body=readFile(base,`${key}.json`,16*1024*1024)}
 if(!body.length||body.at(-1)!==10||sha(body.subarray(0,-1))!==key)throw new Error('Vibe Unified chunk digest mismatch')
 return body.subarray(0,-1)
}
function entries(state:ObjectValue):ObjectValue[]{const history=plain(plain(state.snapshot).history),items=history.entries;if(!Array.isArray(items)||items.length>100000)throw new Error('invalid Vibe Unified history');return items.map(plain)}
function setEntries(state:ObjectValue,items:ObjectValue[]):ObjectValue{return {...state,snapshot:{...plain(state.snapshot),history:{...plain(plain(state.snapshot).history),entries:items}}}}
function deltaReplay(initial:ObjectValue){
 let result=initial
 type Slot={entry:ObjectValue;alive:boolean}
 let slots:Slot[]=[],positions=new Map<string,number[]>()
 const push=(key:string,index:number)=>{let heap=positions.get(key);if(!heap){heap=[];positions.set(key,heap)}heap.push(index);for(let at=heap.length-1;at>0;){const parent=(at-1)>>1;if(heap[parent]!<=heap[at]!)break;[heap[parent],heap[at]]=[heap[at]!,heap[parent]!];at=parent}}
 const pop=(heap:number[])=>{const first=heap[0]!,last=heap.pop()!;if(heap.length){heap[0]=last;for(let at=0;;){const left=at*2+1,right=left+1;if(left>=heap.length)break;const child=right<heap.length&&heap[right]!<heap[left]! ?right:left;if(heap[at]!<=heap[child]!)break;[heap[at],heap[child]]=[heap[child]!,heap[at]!];at=child}}return first}
 const append=(entry:ObjectValue)=>{if(slots.length>=200000)throw new Error('invalid Vibe Unified delta size');const index=slots.length;slots.push({entry,alive:true});if(typeof entry.id==='string')push(entry.id,index)}
 const rebuild=(items:ObjectValue[])=>{slots=[];positions=new Map();for(const item of items)append(item)}
 const first=(key:string):number|undefined=>{const heap=positions.get(key);if(!heap)return undefined;while(heap.length){const index=heap[0]!,slot=slots[index]!;if(slot.alive&&slot.entry.id===key)return index;pop(heap)}return undefined}
 rebuild(entries(initial))
 const apply=(ops:unknown)=>{
  if(!Array.isArray(ops)||ops.length>100000)throw new Error('invalid Vibe Unified delta')
  for(const value of ops){const op=plain(value)
  switch(op.op){
   case 'append_entry':append(plain(op.entry));break
   case 'replace_entry':{const key=string(op.id),index=first(key);if(index===undefined)throw new Error('Vibe Unified delta replaces absent entry');const replacement=plain(op.entry);slots[index]!.entry=replacement;if(replacement.id!==key&&typeof replacement.id==='string')push(replacement.id,index);break}
   case 'remove_entry':{const key=string(op.id);if(first(key)===undefined)throw new Error('Vibe Unified delta removes absent entry');while(first(key)!==undefined){const heap=positions.get(key)!,index=pop(heap);slots[index]!.alive=false}break}
   case 'set_history_entries':if(!Array.isArray(op.entries)||op.entries.length>100000)throw new Error('invalid Vibe Unified delta');rebuild(op.entries.map(plain));break
   case 'set_envelope':result={...result,snapshot:plain(op.state)};break
   default:throw new Error('unknown Vibe Unified delta operation')
  }
  }
 }
 return {
  apply,
  reset(snapshot:ObjectValue){result={...result,snapshot};rebuild(entries(result))},
  value(){return setEntries(result,slots.filter(slot=>slot.alive).map(slot=>slot.entry))}
 }
}
export interface VibeUnifiedSnapshot {sessionId:string;metadata:ObjectValue;entries:ObjectValue[];fingerprint:string;unreadableLogLines?:number}

function journalRecord(bytes:Buffer):ObjectValue|null{
 const marker=Buffer.from(',"record_sha256":"'),start=bytes.lastIndexOf(marker),end=start+marker.length+64
 if(start<0||bytes.subarray(end,end+1).toString()!=='"')return null
 const record=plain(JSON.parse(decode(bytes))),found=digest(record.record_sha256)
 if(sha(Buffer.concat([bytes.subarray(0,start),bytes.subarray(end+1)]))!==found)return null
 return record
}
function replayProjection(replay:ReturnType<typeof deltaReplay>,record:ObjectValue,watermark:number):number{
 if(record.type==='projection_advanced'){
  const payload=plain(record.payload),next=sequence(payload.watermark)
  if(next<watermark)throw new Error('Vibe Unified projection watermark moved backwards')
  replay.reset(plain(payload.snapshot));return next
 }
 if(record.type==='projection_delta'||record.type==='session_relocated'){
  const payload=plain(record.payload),next=sequence(payload.watermark)
  if(next<watermark)throw new Error('Vibe Unified projection watermark moved backwards')
  if(!Array.isArray(payload.delta))throw new Error('invalid Vibe Unified delta')
  if(payload.delta.length){replay.apply(payload.delta);return next}
 }
 return watermark
}

/** Read a generation layout only. Log layout is explicitly rejected until its replay is implemented. */
export function readVibeUnifiedGeneration(sessionDir:string):VibeUnifiedSnapshot{
 privateDirectory(sessionDir)
 const metadataBytes=readFile(sessionDir,'meta.json'),metadata=plain(JSON.parse(decode(metadataBytes)))
 const sessionId=string(metadata.session_id)
 const currentBytes=readFile(sessionDir,'CURRENT'),current=jsonDocument(currentBytes)
 if(current.layout==='log')throw new Error('Vibe Unified log layout requires a separate reader')
 const minor=current.store_format_minor??1
 if(current.layout!==undefined||!Number.isSafeInteger(minor)||(minor as number)>12||(minor as number)<1)throw new Error('unsupported Vibe Unified store layout or version')
 if(current.store_format!=='mistral.vibe.unified-session-store/v1'||current.session_id!==sessionId)throw new Error('invalid Vibe Unified pointer')
 const generation=fileName(current.generation),snapshotSequence=sequence(current.snapshot_sequence)
 if(!/^[0-9]{16}$/.test(generation))throw new Error('invalid Vibe Unified generation')
 const generationsDir=join(sessionDir,'generations');privateDirectory(generationsDir)
 const generationDir=join(generationsDir,generation);privateDirectory(generationDir)
 const manifestBytes=readFile(generationDir,'manifest.json')
 if(sha(manifestBytes.subarray(0,-1))!==digest(current.manifest_sha256))throw new Error('Vibe Unified manifest digest mismatch')
 const manifest=jsonDocument(manifestBytes)
 if(manifest.session_id!==sessionId||manifest.generation!==generation||sequence(manifest.snapshot_sequence)!==snapshotSequence)throw new Error('invalid Vibe Unified manifest')
 const descriptor=plain(manifest.projection_state),documentBytes=readFile(generationDir,fileName(descriptor.path))
 if(sha(documentBytes.subarray(0,-1))!==digest(descriptor.sha256))throw new Error('Vibe Unified projection digest mismatch')
 let projection=jsonDocument(documentBytes)
 const fingerprint=createHash('sha256');for(const part of [metadataBytes,currentBytes,manifestBytes,documentBytes])fingerprint.update(part)
 let chunkBytes=0
 if(projection.session_id!==sessionId)throw new Error('Vibe Unified projection belongs to another session')
 if(descriptor.chunks!==undefined&&descriptor.chunks!==null){
  if(!Array.isArray(descriptor.chunks)||descriptor.chunks.length>10000)throw new Error('invalid Vibe Unified chunks')
  const items:ObjectValue[]=[]
  for(const key of descriptor.chunks){const hash=digest(key),body=chunkBody(sessionDir,hash);chunkBytes+=body.length;if(chunkBytes>128*1024*1024)throw new Error('Vibe Unified chunk budget exceeded');fingerprint.update(body)
   const chunk=JSON.parse(decode(body)) as unknown
   if(!Array.isArray(chunk)||items.length+chunk.length>100000)throw new Error('invalid Vibe Unified chunk')
   items.push(...chunk.map(plain))
  }
  projection=setEntries(projection,items)
 }
 const journal=plain(manifest.recovery_journal_segment),path=string(journal.path)
 if(!/^journal\/[0-9]{16}\.jsonl$/.test(path)||sequence(journal.first_sequence)!==snapshotSequence+1)throw new Error('invalid Vibe Unified journal descriptor')
 const journalDir=join(sessionDir,'journal');privateDirectory(journalDir)
 const data=readFile(journalDir,path.slice('journal/'.length),64*1024*1024)
 const replay=deltaReplay(projection)
 let expected=snapshotSequence+1,previous:string|null=null,watermark=sequence(projection.watermark??0)
 let offset=0
 for(;;){const newline=data.indexOf(10,offset);if(newline<0)break
  const bytes=data.subarray(offset,newline);offset=newline+1
  const record=journalRecord(bytes);if(record===null)throw new Error('Vibe Unified journal digest mismatch')
  const found=digest(record.record_sha256)
  if(sequence(record.sequence)!==expected++||record.previous_record_sha256!==previous)throw new Error('Vibe Unified journal chain mismatch')
  if(record.recovery_journal_record_version!==1||!journalTypes.has(String(record.type)))throw new Error('unknown Vibe Unified journal record')
  previous=found
  watermark=replayProjection(replay,record,watermark)
 }
 if(!readFile(sessionDir,'CURRENT').equals(currentBytes)||!readFile(sessionDir,'meta.json').equals(metadataBytes))throw new Error('Vibe Unified source changed')
 fingerprint.update(data)
 return {sessionId,metadata,entries:entries(replay.value()),fingerprint:fingerprint.digest('hex')}
}

/** Read the newest complete log checkpoint and the committed records after it. */
export function readVibeUnifiedLog(sessionDir:string):VibeUnifiedSnapshot{
 privateDirectory(sessionDir)
 const metadataBytes=readFile(sessionDir,'meta.json'),metadata=plain(JSON.parse(decode(metadataBytes))),sessionId=string(metadata.session_id)
 const currentBytes=readFile(sessionDir,'CURRENT'),pointer=jsonDocument(currentBytes),minor=pointer.store_format_minor
 if(pointer.store_format!=='mistral.vibe.unified-session-store/v1'||pointer.layout!=='log'||pointer.session_id!==sessionId||minor!==12)throw new Error('unsupported Vibe Unified log pointer')
 const logsDir=join(sessionDir,'logs');privateDirectory(logsDir)
 const names=readdirSync(logsDir,{withFileTypes:true}).filter(item=>/^[0-9]{16}-[0-9a-f]{32}\.jsonl$/.test(item.name))
 if(!names.length||names.length>4096||names.some(item=>!item.isFile()||item.isSymbolicLink()))throw new Error('invalid Vibe Unified logs')
 const name=names.map(item=>item.name).sort().at(-1)!,logBytes=readFile(logsDir,name,64*1024*1024)
 const completeEnd=logBytes.lastIndexOf(10)+1,suffix:ObjectValue[]=[]
 let expected:number|null=null,checkpoint:ObjectValue|null=null,unreadableLogLines=0
 for(let end=completeEnd-1;end>=0;){const preceding=end===0?-1:logBytes.lastIndexOf(10,end-1),begin=preceding+1
  if(end-begin>16*1024*1024)throw new Error('Vibe Unified log line too large')
  let record:ObjectValue|null
  try{record=journalRecord(logBytes.subarray(begin,end))}catch{record=null}
  if(record===null){unreadableLogLines++;end=preceding;continue}
  const number=sequence(record.sequence)
  if(expected!==null&&number!==expected-1)throw new Error('Vibe Unified log sequence gap')
  expected=number
  if(record.recovery_journal_record_version!==1||(!journalTypes.has(String(record.type))&&!['log_header','checkpoint','turn'].includes(String(record.type))))throw new Error('unknown Vibe Unified log record')
  if(record.type==='log_header')throw new Error('Vibe Unified log has no checkpoint')
  if(record.type==='checkpoint'){checkpoint=record;break}
  if(journalTypes.has(String(record.type)))suffix.push(record)
  end=preceding
 }
 if(checkpoint===null)throw new Error('Vibe Unified log has no checkpoint')
 const payload=plain(checkpoint.payload),descriptor=plain(payload.projection_state)
 if(typeof payload.kind!=='string'||!payload.kind||typeof payload.created_at!=='string'||!['quiescent','recoverable'].includes(String(payload.execution_state)))throw new Error('invalid Vibe Unified log checkpoint')
 const documentsDir=join(sessionDir,'documents');privateDirectory(documentsDir)
 const fingerprint=createHash('sha256');for(const part of [metadataBytes,currentBytes,logBytes])fingerprint.update(part)
 for(const field of ['checkpoint','runtime_state'] as const){
  const reference=plain(payload[field]),path=fileName(reference.path),expected=digest(reference.sha256)
  if(!/^[a-f0-9]{64}\.json$/.test(path)||path!==`${expected}.json`)throw new Error('invalid Vibe Unified log document descriptor')
  const bytes=readFile(documentsDir,path)
  if(bytes.at(-1)!==10||sha(bytes.subarray(0,-1))!==expected)throw new Error('Vibe Unified log document digest mismatch')
  jsonDocument(bytes);fingerprint.update(bytes)
 }
 if(typeof descriptor.path!=='string'||!/^([a-f0-9]{64})\.json$/.test(descriptor.path)||descriptor.path!==`${digest(descriptor.sha256)}.json`)throw new Error('invalid Vibe Unified projection descriptor')
 const documentBytes=readFile(documentsDir,fileName(descriptor.path))
 if(sha(documentBytes.subarray(0,-1))!==digest(descriptor.sha256))throw new Error('Vibe Unified projection digest mismatch')
 let projection=jsonDocument(documentBytes)
 if(projection.session_id!==sessionId||sequence(projection.snapshot_sequence)!==sequence(checkpoint.sequence))throw new Error('Vibe Unified projection checkpoint mismatch')
 fingerprint.update(documentBytes)
 if(descriptor.chunks!==undefined&&descriptor.chunks!==null){
  if(!Array.isArray(descriptor.chunks)||descriptor.chunks.length>10000)throw new Error('invalid Vibe Unified chunks')
  const items:ObjectValue[]=[];let budget=0
  for(const key of descriptor.chunks){const body=chunkBody(sessionDir,digest(key));budget+=body.length;if(budget>128*1024*1024)throw new Error('Vibe Unified chunk budget exceeded');fingerprint.update(body)
   const chunk=JSON.parse(decode(body)) as unknown;if(!Array.isArray(chunk)||items.length+chunk.length>100000)throw new Error('invalid Vibe Unified chunk');items.push(...chunk.map(plain))}
  projection=setEntries(projection,items)
 }
 const replay=deltaReplay(projection)
 let watermark=sequence(projection.watermark??0)
 for(const record of suffix.reverse())watermark=replayProjection(replay,record,watermark)
 if(!readFile(sessionDir,'CURRENT').equals(currentBytes)||!readFile(sessionDir,'meta.json').equals(metadataBytes)||!readFile(logsDir,name,64*1024*1024).equals(logBytes))throw new Error('Vibe Unified source changed')
 return {sessionId,metadata,entries:entries(replay.value()),fingerprint:fingerprint.digest('hex'),unreadableLogLines}
}

export function vibeUnifiedLayout(sessionDir:string):'generation'|'log'{
 privateDirectory(sessionDir)
 const current=jsonDocument(readFile(sessionDir,'CURRENT'))
 if(current.layout==='log')return 'log'
 if(current.layout===undefined)return 'generation'
 throw new Error('unsupported Vibe Unified store layout')
}

export function vibeUnifiedUnsupportedLayoutFingerprint(sessionDir:string):string{
 privateDirectory(sessionDir)
 const bytes=readFile(sessionDir,'CURRENT'),current=jsonDocument(bytes)
 if(current.layout===undefined||current.layout==='log')throw new Error('Vibe Unified source changed')
 return sha(bytes)
}
