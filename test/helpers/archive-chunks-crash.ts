import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { ArchiveChunkStore } from '../../src/archive/chunk-store.ts'
const root=process.argv[2]!
// Keep the owned fixture alive until the parent explicitly kills it.
setInterval(()=>{},1000)
import { DatabaseSync } from 'node:sqlite'
import { chmodSync } from 'node:fs'
if (process.argv[3] === 'unknown-wal' || process.argv[3] === 'identity-wal') {
 const db=new DatabaseSync(root);chmodSync(root,0o600);db.exec('PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0');if(process.argv[3]==='identity-wal')db.exec("UPDATE identity SET scope='{}'");else db.exec('CREATE TABLE unknown(x);INSERT INTO unknown VALUES(42)');process.send?.('staged');await new Promise(()=>{})
}
const scope={principal:'owner',project:'project',source:'source'}
const store=new ArchiveChunkStore(root,{authorize:()=>true})
let keeper: DatabaseSync | undefined
if(process.argv[3]==='sealed-wal'){keeper=new DatabaseSync(join(root,createHash('sha256').update(scope.project).digest('hex'),createHash('sha256').update(scope.source).digest('hex'),'v2','chunks.sqlite'));keeper.prepare('SELECT count(*) FROM blobs').get();const ref=await store.putText(scope,(async function*(){yield 'sealed only in WAL'})());process.send?.({sealed:ref});process.send?.('staged');await new Promise(()=>{})}
await store.putText(scope,(async function*(){
 for(let i=0;i<40;i++)yield 'x'.repeat(16384)
 process.send?.('staged')
 await new Promise(()=>{})
})())
