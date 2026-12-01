import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash,createHmac} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {ArchiveCatalog,type RecordInput,type SearchPage,type SearchHit} from '../src/archive/catalog.ts'
import {ArchiveChunkStore} from '../src/archive/chunk-store.ts'
const location=(root:string)=>{const h=(s:string)=>createHash('sha256').update(s).digest('hex');return join(root,h(scope.project),h(scope.source),'v2')}
const scope={principal:'owner',project:'project',source:'source'}
async function fixture(entries:readonly {conversation:string;messages:readonly {id:string;text:string}[]}[]){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'archive-search-'))),chunks=new ArchiveChunkStore(root,{authorize:()=>true}),catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks})
 const job=await catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'0',manifest:{history:true,raw:false,attachments:false}})
 await catalog.stage(scope,job.job,(async function*():AsyncGenerator<RecordInput>{for(const c of entries){yield {type:'conversation',id:c.conversation,title:c.conversation};for(const m of c.messages){const body=await chunks.putText(scope,(async function*(){for(let i=0;i<m.text.length;i+=16384)yield m.text.slice(i,i+16384)})());yield {type:'message',conversation:c.conversation,id:m.id,role:'user',timestamp:null,content:body.id}}yield {type:'conversation-end',id:c.conversation,semantics:'snapshot-retain'}}yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}})())
 await catalog.command(scope,{type:'publish',job:job.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
 return {root,chunks,catalog}
}
test('search reads real published messages and continues inside a body',async t=>{
 const f=await fixture([{conversation:'c',messages:[{id:'m',text:'xxababacatail'}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 let cursor:string|undefined,pages=0;const hits:SearchHit[]=[]
 do{const page=await f.catalog.query(scope,{type:'search',text:'abaca',scanBudgetBytes:3,...(cursor?{cursor}:{})});assert.ok(page.scannedBytes<=2);hits.push(...page.items);cursor=page.nextCursor??undefined;pages++}while(cursor)
 assert.ok(pages>5);assert.deepEqual(hits.map(h=>[h.conversation,h.message,h.offsetCodeUnits]),[['c','m',4]])
})
async function collect(catalog:ArchiveCatalog,text:string,options:{scanBudgetBytes?:number;limit?:number;maxBytes?:number}={}){
 let cursor:string|undefined,pages=0,bytes=0;const hits:SearchHit[]=[]
 do{const page=await catalog.query(scope,{type:'search',text,...options,...(cursor?{cursor}:{})});assert.ok(page.scannedBytes<=((options.scanBudgetBytes??262144)&~1));assert.ok(page.scannedRecords<=64);bytes+=page.scannedBytes;hits.push(...page.items);if(cursor&&page.nextCursor)assert.notEqual(page.nextCursor,cursor);cursor=page.nextCursor??undefined;assert.ok(++pages<20000)}while(cursor)
 return {hits,pages,bytes}
}
test('UTF16 matching agrees with indexOf across overlaps, NUL, lone surrogates and chunk boundaries',async t=>{
 const bodies=['','aaaaababababac','\0start\ud800middle\udc00end😀','a'.repeat(16383)+'😀tail','a'.repeat(4096)+'tail','miss']
 const needles=['aaab','ababa','abac','\0','\ud800','\udc00','😀','\ud83d','\ude00','a'.repeat(4096),'longer-than-miss','tail','missing']
 const f=await fixture([{conversation:'c',messages:bodies.map((text,i)=>({id:String(i),text}))}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 for(const needle of needles){const result=await collect(f.catalog,needle,{scanBudgetBytes:8193});assert.deepEqual(result.hits.map(h=>[h.message,h.offsetCodeUnits]),bodies.flatMap((body,i)=>{const at=body.indexOf(needle);return at<0?[]:[[String(i),at]]}))}
})
test('tiny budgets retain matcher prefix and never rewind an already paginated body',async t=>{
 const text='x'.repeat(80)+'ababac'+ 'y'.repeat(20),f=await fixture([{conversation:'c',messages:[{id:'m',text}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 const original=f.chunks.readText.bind(f.chunks),offsets:number[]=[];f.chunks.readText=(s,id,r={})=>{offsets.push(r.offsetCodeUnits??0);assert.equal(r.maxCodeUnits,1);return original(s,id,r)}
 const r=await collect(f.catalog,'ababac',{scanBudgetBytes:2});assert.deepEqual(r.hits.map(h=>h.offsetCodeUnits),[80]);assert.equal(r.bytes,172);assert.deepEqual(offsets,Array.from({length:86},(_,i)=>i));assert.ok(r.pages>80)
})
test('search traversal follows lexical conversation and native source order, including retained membership',async t=>{
 const f=await fixture([{conversation:'z',messages:[{id:'z',text:'hit'}]},{conversation:'a',messages:[{id:'b',text:'hitb'},{id:'a',text:'hita'}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 const update=await f.catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'0',manifest:{history:true,raw:false,attachments:false}})
 await f.catalog.command(scope,{type:'resume',job:update.job,token:update.resume!,sourceFingerprint:'fp',adapterVersion:'v1'})
 const body=await f.chunks.putText(scope,(async function*(){yield 'hit-new'})())
 await f.catalog.stage(scope,update.job,(async function*():AsyncGenerator<RecordInput>{yield {type:'conversation',id:'a',title:'a'};yield {type:'message',conversation:'a',id:'a',role:'user',timestamp:null,content:body.id};yield {type:'conversation-end',id:'a',semantics:'snapshot-retain'};yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}})())
 await f.catalog.command(scope,{type:'publish',job:update.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
 const result=await collect(f.catalog,'hit',{limit:1});assert.deepEqual(result.hits.map(h=>[h.conversation,h.message,h.inLatestSource]),[['a','a',true],['a','b',false],['z','z',true]])
})
test('many empty conversations and bodies return advancing zero-hit pages without false completion',async t=>{
 const entries=Array.from({length:140},(_,i)=>({conversation:String(i).padStart(3,'0'),messages:i%2?[{id:'empty',text:''}]:[]}));entries.push({conversation:'tail',messages:[{id:'m',text:'needle'}]})
 const f=await fixture(entries);t.after(()=>rmSync(f.root,{recursive:true,force:true}));const result=await collect(f.catalog,'needle');assert.ok(result.pages>=4);assert.deepEqual(result.hits.map(h=>[h.conversation,h.message]),[['tail','m']])
})
test('invalid input is rejected even without a source; private staged output is not searchable',async t=>{
 const f=await fixture([]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 for(const bad of [{text:''},{text:'a'.repeat(4097)},{scanBudgetBytes:1},{scanBudgetBytes:1048577},{limit:0},{maxBytes:0},{cursor:'bad'}])await assert.rejects(f.catalog.query(scope,{type:'search',text:'x',...bad}),{code:'cursor' in bad?'invalid_cursor':'invalid_input'})
 const body=await f.chunks.putText(scope,(async function*(){yield 'private'})()),job=await f.catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'0',manifest:{history:true,raw:false,attachments:false}})
 await f.catalog.command(scope,{type:'resume',job:job.job,token:job.resume!,sourceFingerprint:'fp',adapterVersion:'v1'})
 await f.catalog.stage(scope,job.job,(async function*():AsyncGenerator<RecordInput>{yield {type:'conversation',id:'private',title:'private'};yield {type:'message',conversation:'private',id:'m',role:'user',timestamp:null,content:body.id}})())
 assert.deepEqual((await collect(f.catalog,'private')).hits,[])
})
test('signed cursor rejects tampering, needle/budget/principal rebinding and a new head',async t=>{
 const f=await fixture([{conversation:'c',messages:[{id:'m',text:'a'.repeat(30)+'needle'}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 const first=await f.catalog.query(scope,{type:'search',text:'needle',scanBudgetBytes:2});assert.ok(first.nextCursor)
 for(const request of [{cursor:first.nextCursor!.slice(0,-1)+'!'},{text:'other'},{scanBudgetBytes:4},{limit:1},{maxBytes:262144}])await assert.rejects(f.catalog.query(scope,{type:'search',text:'needle',scanBudgetBytes:2,cursor:first.nextCursor!,...request}),{code:'invalid_cursor'})
 await assert.rejects(f.catalog.query({...scope,principal:'reader'},{type:'search',text:'needle',scanBudgetBytes:2,cursor:first.nextCursor!}),{code:'invalid_cursor'})
 const j=await f.catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'0',manifest:{history:true,raw:false,attachments:false}});await f.catalog.command(scope,{type:'resume',job:j.job,token:j.resume!,sourceFingerprint:'fp',adapterVersion:'v1'});await f.catalog.stage(scope,j.job,(async function*():AsyncGenerator<RecordInput>{yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}})());await f.catalog.command(scope,{type:'publish',job:j.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
 await assert.rejects(f.catalog.query(scope,{type:'search',text:'needle',scanBudgetBytes:2,cursor:first.nextCursor!}),{code:'stale_cursor'})
})
test('head publication or grant revocation during search yields rejects the partial result',async t=>{
 const f=await fixture([{conversation:'c',messages:[{id:'m',text:'a'.repeat(17000)+'needle'}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 let allowed=true;const restricted=new ArchiveCatalog(f.root,{authorize:()=>allowed,chunks:f.chunks}),read=f.chunks.readText.bind(f.chunks)
 f.chunks.readText=(...args)=>{const p=read(...args);allowed=false;return p}
 await assert.rejects(restricted.query(scope,{type:'search',text:'needle'}),{code:'forbidden'});allowed=true;f.chunks.readText=read
 const j=await f.catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'0',manifest:{history:true,raw:false,attachments:false}});await f.catalog.command(scope,{type:'resume',job:j.job,token:j.resume!,sourceFingerprint:'fp',adapterVersion:'v1'});await f.catalog.stage(scope,j.job,(async function*():AsyncGenerator<RecordInput>{yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}})())
 let publish:Promise<unknown>|undefined;f.chunks.readText=(...args)=>{const p=read(...args);publish??=f.catalog.command(scope,{type:'publish',job:j.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true});return p}
 await assert.rejects(f.catalog.query(scope,{type:'search',text:'needle'}),{code:'stale_cursor'});await publish
})
test('maximum escaped IDs use compact cursors and response limits fail visibly',async t=>{
 const c='\u0001'.repeat(4096),m='\u0002'.repeat(4096),f=await fixture([{conversation:c,messages:[{id:m,text:'xxhit'}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 const first=await f.catalog.query(scope,{type:'search',text:'hit',scanBudgetBytes:2});assert.ok(first.nextCursor!.length<512);assert.ok(!Buffer.from(first.nextCursor!.split('.')[0]!,'base64url').toString().includes(c))
 const result=await collect(f.catalog,'hit',{scanBudgetBytes:2});assert.equal(result.hits[0]!.conversation,c);assert.equal(result.hits[0]!.message,m)
 await assert.rejects(f.catalog.query(scope,{type:'search',text:'hit',maxBytes:1000}),{code:'budget_exceeded'})
})

test('actual native metadata row results remain bounded to64 per response, including resume anchors',async t=>{
 const entries=Array.from({length:180},(_,i)=>({conversation:String(i).padStart(3,'0'),messages:i%2?[{id:'m',text:''}]:[]})),f=await fixture(entries);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 const probe=new DatabaseSync(join(location(f.root),'catalog.sqlite')),proto=Object.getPrototypeOf(probe.prepare('SELECT 1')),get=proto.get;probe.close()
 let count=0,maximum=0;proto.get=function(this:unknown,...args:unknown[]){const row=Reflect.apply(get,this,args) as Record<string,unknown>|undefined;if(row&&'rowid' in row&&('title' in row||'content' in row))count++;return row}
 try{let cursor:string|undefined;do{count=0;const p=await f.catalog.query(scope,{type:'search',text:'missing',...(cursor?{cursor}:{})});maximum=Math.max(maximum,count);assert.ok(count<=64);cursor=p.nextCursor??undefined}while(cursor)}finally{proto.get=get}
 assert.equal(maximum,64);console.log('SEARCH_ROW_EVIDENCE',JSON.stringify({maximumMetadataRows:maximum}))
})
test('authenticated impossible progress tuples fail and maximum numeric cursor remains compact',async t=>{
 const f=await fixture([{conversation:'c',messages:[{id:'m',text:'a'.repeat(30)}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 const q={type:'search' as const,text:'needle',scanBudgetBytes:2},first=await f.catalog.query(scope,q),payload=JSON.parse(Buffer.from(first.nextCursor!.split('.')[0]!,'base64url').toString())
 const db=new DatabaseSync(join(location(f.root),'catalog.sqlite')),key=db.prepare('SELECT cursor_key FROM head').get()!.cursor_key as string;db.close()
 const sign=(position:unknown)=>{const p=Buffer.from(JSON.stringify({...payload,position})).toString('base64url');return p+'.'+createHmac('sha256',Buffer.from(key,'hex')).update(p).digest('base64url')}
 const valid=payload.position as number[],c=valid[2]!,m=valid[3]!
 for(const state of [[2,2,c,m,1,0],[1,5,c,m,1,0],[1,2,c,m,0,1],[1,2,c,m,31,0],[1,2,c,m,1,6],[1,2,c,m,-1,0],[1,1,c,m,0,0],[1,3,c,m,1,0],[1,4,c,0,1,0],[1,2,c+999,m,1,0],[1,2,c,m+999,1,0],[1,0,1,0,0,0]])await assert.rejects(f.catalog.query(scope,{...q,cursor:sign(state)}),{code:'invalid_cursor'})
 const bytes=Buffer.byteLength(sign([1,2,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,4095]));assert.ok(bytes<512);console.log('SEARCH_CURSOR_EVIDENCE',JSON.stringify({maximumNumericTokenBytes:bytes}))
})
test('corrupt chunks, invalid reference kinds and oversized anchor cells fail visibly before transfer',async t=>{
 for(const mode of ['corrupt','kind','oversized'] as const){
  const f=await fixture([{conversation:'c',messages:[{id:'m',text:'needle'}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
  const first=await f.catalog.query(scope,{type:'search',text:'needle',scanBudgetBytes:2})
  if(mode==='corrupt'){const db=new DatabaseSync(join(location(f.root),'chunks.sqlite'));db.exec("UPDATE chunks SET data=x'00'");db.close()}
  else if(mode==='kind'){const raw=await f.chunks.putRaw(scope,(async function*(){yield {kind:'literal',value:null} as const})());const db=new DatabaseSync(join(location(f.root),'catalog.sqlite'));db.prepare('UPDATE messages SET content=?').run(raw.id);db.close()}
  else{const db=new DatabaseSync(join(location(f.root),'catalog.sqlite'));db.prepare('UPDATE messages SET pos=?').run('X'.repeat(4*1024**2));db.close()}
  await assert.rejects(f.catalog.query(scope,{type:'search',text:'needle',scanBudgetBytes:2,cursor:first.nextCursor!}),{code:mode==='kind'?'invalid_reference':'unsafe_store'})
 }
})
test('actual body range reads have no catalog transaction spanning I/O',async t=>{
 const f=await fixture([{conversation:'c',messages:[{id:'m',text:'a'.repeat(20000)+'needle'}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 const proto=DatabaseSync.prototype,exec=proto.exec,read=f.chunks.readText.bind(f.chunks);let transaction=false
 proto.exec=function(sql:string){if(sql==='BEGIN')transaction=true;if(sql==='COMMIT'||sql==='ROLLBACK')transaction=false;return Reflect.apply(exec,this,[sql])}
 f.chunks.readText=(...args)=>{assert.equal(transaction,false);return read(...args)}
 try{assert.equal((await collect(f.catalog,'needle')).hits[0]!.offsetCodeUnits,20000)}finally{proto.exec=exec}
})
test('a fitting hit page is returned before later scan progress can exhaust its response envelope',async t=>{
 const f=await fixture([{conversation:'c',messages:[{id:'a',text:'hit'},{id:'b',text:'x'.repeat(20000)}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 const one=await f.catalog.query(scope,{type:'search',text:'hit',limit:1}),budget=Buffer.byteLength(JSON.stringify(one))
 const first=await f.catalog.query(scope,{type:'search',text:'hit',maxBytes:budget});assert.equal(first.items.length,1);assert.ok(Buffer.byteLength(JSON.stringify(first))<=budget);assert.ok(first.nextCursor)
 let cursor:string|null=first.nextCursor;do{const page:SearchPage=await f.catalog.query(scope,{type:'search',text:'hit',maxBytes:budget,cursor});assert.equal(page.items.length,0);assert.ok(Buffer.byteLength(JSON.stringify(page))<=budget);cursor=page.nextCursor}while(cursor)
})

test('missing sources validate search requests and return bounded empty search shape',async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'search-empty-')));t.after(()=>rmSync(root,{recursive:true,force:true}));const chunks=new ArchiveChunkStore(root,{authorize:()=>true}),catalog=new ArchiveCatalog(root,{authorize:()=>true,chunks})
 assert.deepEqual(await catalog.query(scope,{type:'search',text:'\0\ud800'}),{revision:null,items:[],nextCursor:null,scannedBytes:0,scannedRecords:0})
 await assert.rejects(catalog.query(scope,{type:'search',text:'x',maxBytes:1}),{code:'budget_exceeded'});await assert.rejects(catalog.query(scope,{type:'search',text:'x',scanBudgetBytes:1}),{code:'invalid_input'});await assert.rejects(catalog.query(scope,{type:'search',text:'x',cursor:'bad'}),{code:'invalid_cursor'})
})
test('delta source membership stays unknown and search returns first match only',async t=>{
 const f=await fixture([{conversation:'c',messages:[{id:'m',text:'hit-hit'}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 const j=await f.catalog.command(scope,{type:'begin',sourceFingerprint:'fp',adapterVersion:'v1',startPosition:'0',manifest:{history:true,raw:false,attachments:false}});await f.catalog.command(scope,{type:'resume',job:j.job,token:j.resume!,sourceFingerprint:'fp',adapterVersion:'v1'})
 const body=await f.chunks.putText(scope,(async function*(){yield 'hit-edited-hit'})())
 await f.catalog.stage(scope,j.job,(async function*():AsyncGenerator<RecordInput>{yield {type:'conversation',id:'c',title:'c'};yield {type:'message',conversation:'c',id:'m',role:'user',timestamp:null,content:body.id};yield {type:'conversation-end',id:'c',semantics:'delta'};yield {type:'checkpoint',position:'end',sourceFingerprint:'fp',inventoryComplete:true}})());await f.catalog.command(scope,{type:'publish',job:j.job,completeness:'complete',sourceFingerprint:'fp',inventoryComplete:true})
 const result=await collect(f.catalog,'hit');assert.equal(result.hits.length,1);assert.equal(result.hits[0]!.offsetCodeUnits,0);assert.ok(!('inLatestSource' in result.hits[0]!))
})
test('zero-hit scan shrinks progress to fit an available advancing response envelope',async t=>{
 const f=await fixture([{conversation:'c',messages:[{id:'m',text:'x'.repeat(20000)}]}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 const tiny=await f.catalog.query(scope,{type:'search',text:'missing',scanBudgetBytes:2}),budget=Buffer.byteLength(JSON.stringify(tiny))
 let page=await f.catalog.query(scope,{type:'search',text:'missing',scanBudgetBytes:1048576,maxBytes:budget});if(page.scannedBytes===0){assert.ok(page.nextCursor);page=await f.catalog.query(scope,{type:'search',text:'missing',scanBudgetBytes:1048576,maxBytes:budget,cursor:page.nextCursor})}assert.equal(page.items.length,0);assert.ok(page.nextCursor);assert.ok(page.scannedBytes>0);assert.ok(Buffer.byteLength(JSON.stringify(page))<=budget)
})
test('earlier zero-hit records yield an advancing page when a later hit needs fresh response counters',async t=>{
 const messages=Array.from({length:9},(_,i)=>({id:String(i),text:'x'}));messages.push({id:'hit',text:'hit'})
 const f=await fixture([{conversation:'c',messages}]);t.after(()=>rmSync(f.root,{recursive:true,force:true}))
 const baseline=await f.catalog.query(scope,{type:'search',text:'hit',limit:1});assert.equal(baseline.items.length,1);assert.equal(baseline.scannedRecords,10);assert.equal(baseline.scannedBytes,24)
 // The same hit/cursor fits on its own: signatures/binding digests have fixed
 // lengths, while a fresh response counts only this three-unit message.
 const budget=Buffer.byteLength(JSON.stringify({...baseline,scannedBytes:6,scannedRecords:1}))
 const first=await f.catalog.query(scope,{type:'search',text:'hit',limit:1,maxBytes:budget});assert.equal(first.items.length,0);assert.ok(first.nextCursor);assert.equal(first.scannedRecords,10);assert.equal(first.scannedBytes,24);assert.ok(Buffer.byteLength(JSON.stringify(first))<=budget)
 const second=await f.catalog.query(scope,{type:'search',text:'hit',limit:1,maxBytes:budget,cursor:first.nextCursor});assert.equal(second.items.length,1);assert.equal(second.items[0]!.message,'hit');assert.equal(second.items[0]!.offsetCodeUnits,0);assert.equal(second.scannedRecords,1);assert.equal(second.scannedBytes,6);assert.notEqual(second.nextCursor,first.nextCursor);assert.ok(Buffer.byteLength(JSON.stringify(second))<=budget)
 const end=await f.catalog.query(scope,{type:'search',text:'hit',limit:1,maxBytes:budget,cursor:second.nextCursor!});assert.equal(end.items.length,0);assert.equal(end.nextCursor,null)
})
