import { constants, closeSync, fstatSync, ftruncateSync, lstatSync, mkdtempSync, openSync, readSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeSync, type Stats } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Format 1 creates schema/identity before any blob. Its immutable header and the
// largest supported identity (two 4096-code-unit IDs) occupy at most 32 pages.
// Snapshot only this fixed header window, never the growing blob tables. SQLite
// itself validates the resulting schema/identity. WAL checksums and transaction
// commit markers select the actual current header, including a cold crash WAL.
const HEADER_PAGES = 32
export class ChunkHeaderError extends Error {
 readonly code: 'unsafe_store' | 'write_conflict' | 'budget_exceeded'
 constructor(code: 'unsafe_store' | 'write_conflict' | 'budget_exceeded' = 'unsafe_store') { super('Chunk header validation failed'); this.code = code }
}
function unsafe(): never { throw new ChunkHeaderError() }
function regular(s: Stats) { if(!s.isFile() || s.nlink!==1 || s.uid!==process.getuid?.() || (s.mode&0o777)!==0o600) unsafe() }
function same(a:Stats,b:Stats) { return a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs }
function exact(fd:number, buffer:Buffer, position:number) { let n=0;while(n<buffer.length){const got=readSync(fd,buffer,n,buffer.length-n,position+n);if(!got)unsafe();n+=got} }
function sum(buffer:Buffer,a:number,b:number,little:boolean):[number,number] {
 for(let i=0;i<buffer.length;i+=8){a=(a+(little?buffer.readUInt32LE(i):buffer.readUInt32BE(i))+b)>>>0;b=(b+(little?buffer.readUInt32LE(i+4):buffer.readUInt32BE(i+4))+a)>>>0}return[a,b]
}
// Reject relocated/interior schema layouts and oversized declared cells before
// SQLite can allocate schema/identity records from an untrusted sparse header.
function leaf(page:Buffer,base:number,cells:number,maxPayload:number){
 if(page[base]!==13||page.readUInt16BE(base+3)!==cells)unsafe()
 for(let i=0;i<cells;i++){
  let at=page.readUInt16BE(base+8+i*2),value=0,done=false
  if(at<base+8+cells*2||at>=page.length)unsafe()
  for(let n=0;n<9&&at<page.length;n++,at++){
   const byte=page[at]!;value=value*(n===8?256:128)+(n===8?byte:byte&127)
   if(value>maxPayload)unsafe()
   if(n===8||!(byte&128)){done=true;break}
  }
  if(!done)unsafe()
 }
}
/** Owned, bounded private header copy; no SQLite call can touch source sidecars. */
function headerSnapshot(path:string, validate:()=>void, maxWalBytes:number, cells:5|10):{path:string;dispose:()=>void} {
 const root=mkdtempSync(join(realpathSync(tmpdir()),'archive-chunk-header-'))
 const rootIdentity=lstatSync(root)
 let destinationIdentity: Stats | undefined
 const dispose=()=>{
  const current=lstatSync(root)
  if(!current.isDirectory()||(current.mode&0o777)!==0o700||current.uid!==process.getuid?.()||current.dev!==rootIdentity.dev||current.ino!==rootIdentity.ino)unsafe()
  const entries=readdirSync(root)
  for(const name of entries){
   if(!['header.sqlite','header.sqlite-wal','header.sqlite-shm','header.sqlite-journal'].includes(name))unsafe()
   const stat=lstatSync(join(root,name));regular(stat)
   if(name==='header.sqlite'&&destinationIdentity&&(stat.dev!==destinationIdentity.dev||stat.ino!==destinationIdentity.ino))unsafe()
  }
  for(const name of entries)unlinkSync(join(root,name))
  rmdirSync(root)
 }
 let database:number|undefined,wal:number|undefined,output:number|undefined
 try {
  validate(); database=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);const before=fstatSync(database);regular(before)
  const header=Buffer.alloc(100);exact(database,header,0)
  if(header.subarray(0,16).toString('binary')!=='SQLite format 3\0')unsafe()
  const pageSize=header.readUInt16BE(16)===1?65536:header.readUInt16BE(16)
  if(pageSize!==4096||before.size%pageSize!==0||header[18]!==2||header[19]!==2||header[20]!==0)unsafe()
  try{lstatSync(path+'-journal');unsafe()}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
  const destination=join(root,'header.sqlite');output=openSync(destination,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);destinationIdentity=fstatSync(output)
  const mainPages=Math.min(HEADER_PAGES,Math.floor(before.size/pageSize))
  const page=Buffer.alloc(pageSize)
  for(let i=0;i<mainPages;i++){exact(database,page,i*pageSize);writeSync(output,page,0,page.length,i*pageSize)}
  let snapshotSize=before.size,walBefore:Stats|undefined
  try{wal=openSync(path+'-wal',constants.O_RDONLY|constants.O_NOFOLLOW)}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
  if(wal!==undefined){
   walBefore=fstatSync(wal);regular(walBefore);if(walBefore.size>maxWalBytes)throw new ChunkHeaderError('budget_exceeded')
   if(walBefore.size>=32){
    if((walBefore.size-32)%(24+pageSize)!==0)unsafe()
    const wh=Buffer.alloc(32);exact(wal,wh,0);const magic=wh.readUInt32BE(0),little=magic===0x377f0682
    if((!little&&magic!==0x377f0683)||wh.readUInt32BE(4)!==3007000||wh.readUInt32BE(8)!==pageSize)unsafe()
    let [a,b]=sum(wh.subarray(0,24),0,0,little)
    if(a!==wh.readUInt32BE(24)||b!==wh.readUInt32BE(28))unsafe()
    const pending=new Map<number,Buffer>(),committed=new Map<number,Buffer>(),fh=Buffer.alloc(24)
    for(let offset=32;offset+24+pageSize<=walBefore.size;offset+=24+pageSize){
     exact(wal,fh,offset);exact(wal,page,offset+24)
     if(!fh.subarray(8,16).equals(wh.subarray(16,24)))unsafe()
     const [nextA,nextB]=sum(page,...sum(fh.subarray(0,8),a,b,little),little)
     if(nextA!==fh.readUInt32BE(16)||nextB!==fh.readUInt32BE(20))unsafe()
     a=nextA;b=nextB;const number=fh.readUInt32BE(0),size=fh.readUInt32BE(4)
     if(!number)unsafe()
     if(number<=HEADER_PAGES)pending.set(number,Buffer.from(page))
     if(size){
      if(size*pageSize>before.size+maxWalBytes)unsafe()
      snapshotSize=size*pageSize
      for(const [number,data]of pending)committed.set(number,data)
      pending.clear()
     }
    }
    for(const[number,data]of committed)writeSync(output,data,0,data.length,(number-1)*pageSize)
   }else if(walBefore.size!==0)unsafe()
  }
  ftruncateSync(output,snapshotSize);closeSync(output);output=undefined
  const probe=openSync(destination,constants.O_RDONLY|constants.O_NOFOLLOW)
  try{const roots=Buffer.alloc(8192);exact(probe,roots,0);if(roots.readUInt16BE(16)!==4096||roots[18]!==2||roots[19]!==2||roots[20]!==0)unsafe();leaf(roots.subarray(0,4096),100,cells,2048);leaf(roots.subarray(4096),0,1,65536)}finally{closeSync(probe)}
  validate()
  if(!same(before,fstatSync(database))||!same(before,lstatSync(path)))throw new ChunkHeaderError('write_conflict')
  if(walBefore&&(!same(walBefore,fstatSync(wal!))||!same(walBefore,lstatSync(path+'-wal'))))throw new ChunkHeaderError('write_conflict')
  if(!walBefore){try{lstatSync(path+'-wal');throw new ChunkHeaderError('write_conflict')}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}}
  return{path:destination,dispose}
 }catch(e){try{dispose()}catch{/* never remove unexpected entries or mask the original bounded failure */}throw e}
 finally{if(output!==undefined)closeSync(output);if(database!==undefined)closeSync(database);if(wal!==undefined)closeSync(wal)}
}

/** Frozen chunk format: five schema cells, identity at root 2. */
export function chunkHeaderSnapshot(path:string, validate:()=>void, maxWalBytes:number) {
 return headerSnapshot(path,validate,maxWalBytes,5)
}
/** Frozen catalog format: ten schema cells, identity at root 2. */
export function catalogHeaderSnapshot(path:string, validate:()=>void, maxWalBytes:number) {
 return headerSnapshot(path,validate,maxWalBytes,10)
}
