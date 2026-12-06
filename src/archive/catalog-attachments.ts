import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readSync, unlinkSync, writeSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { join, resolve } from 'node:path'
import type { ChunkScope } from './chunk-store.ts'
import type { ExistingAttachment } from './catalog-types.ts'
import { privateArchiveAncestors, privateArchiveDirectory, privateArchiveFile, sameArchiveInode, syncChunkDirectory } from './chunk-store-fs.ts'

const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const maxBytes = 64 * 1024 * 1024
const invalid = ():never => { throw new Error('unsafe converted attachment') }
const hex = /^[a-f0-9]{64}$/

/** Immutable, content-addressed v2 files. A descriptor alone never authorizes a read. */
export class CatalogAttachmentStore {
  private readonly root: string
  private readonly authorize: (scope: Readonly<ChunkScope>) => boolean
  private readonly verified = new Map<string,{ino:bigint;dev:bigint;size:number;mtimeMs:number;ctimeMs:number}>()
  constructor(root: string, authorize: (scope: Readonly<ChunkScope>) => boolean) { this.root = resolve(root); this.authorize=authorize }
  private check(scope: ChunkScope) { if (!this.authorize(scope)) throw new Error('forbidden') }
  private location(scope: ChunkScope, create: boolean) {
    this.check(scope); privateArchiveAncestors(this.root, invalid); privateArchiveDirectory(this.root, invalid)
    let dir = this.root
    const entries = [{path:dir, stat:lstatSync(dir)}]
    for (const name of [digest(scope.project), digest(scope.source), 'v2', 'attachments']) {
      dir = join(dir,name); privateArchiveDirectory(dir, invalid, create); entries.push({path:dir,stat:lstatSync(dir)})
    }
    const validate = () => {
      this.check(scope); privateArchiveAncestors(this.root, invalid)
      for (const entry of entries) {
        privateArchiveDirectory(entry.path,invalid)
        if (!sameArchiveInode(entry.stat,lstatSync(entry.path))) invalid()
      }
    }
    validate(); return {dir,validate,stat:entries.at(-1)!.stat}
  }
  private valid(a: ExistingAttachment) {
    if (!hex.test(a.sha256) || !Number.isSafeInteger(a.size) || a.size < 0 || a.size > maxBytes) invalid()
  }
  private verifiedStat(scope: ChunkScope, a: ExistingAttachment): Stats|null {
    try {
      this.valid(a)
      const loc=this.location(scope,false), path=join(loc.dir,`${a.sha256}.bin`)
      const named=privateArchiveFile(path,invalid)!
      if (named.size !== a.size) return null
      const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW)
      try {
        const before=fstatSync(fd)
        if (!sameArchiveInode(named,before) || before.size !== a.size) return null
        const hash=createHash('sha256'), buffer=Buffer.allocUnsafe(65536)
        let offset=0
        while (offset < a.size) {
          const count=readSync(fd,buffer,0,Math.min(buffer.length,a.size-offset),offset)
          if (!count) return null
          hash.update(buffer.subarray(0,count)); offset+=count; loc.validate()
        }
        const after=fstatSync(fd), final=privateArchiveFile(path,invalid)!
        return hash.digest('hex')===a.sha256 && sameArchiveInode(before,after) && sameArchiveInode(after,final) &&
          before.size===after.size && before.mtimeMs===after.mtimeMs && before.ctimeMs===after.ctimeMs ? after : null
      } finally { closeSync(fd) }
    } catch { return null }
  }
  verify(scope: ChunkScope, a: ExistingAttachment): boolean {return this.verifiedStat(scope,a)!==null}
  /** Stream an already published descriptor without exposing arbitrary store paths. */
  async *read(scope: ChunkScope, a: ExistingAttachment, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    this.valid(a)
    const loc=this.location(scope,false), path=join(loc.dir,`${a.sha256}.bin`)
    const named=privateArchiveFile(path,invalid)!
    if(named.size!==a.size)invalid()
    const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW)
    try {
      const before=fstatSync(fd)
      if(!sameArchiveInode(before,named)||before.size!==a.size)invalid()
      const hash=createHash('sha256'), buffer=Buffer.allocUnsafe(65536)
      let offset=0
      while(offset<a.size){
        signal?.throwIfAborted();loc.validate()
        const count=readSync(fd,buffer,0,Math.min(buffer.length,a.size-offset),offset)
        if(!count)invalid()
        const part=Buffer.from(buffer.subarray(0,count));hash.update(part);offset+=count
        yield part
      }
      const after=fstatSync(fd), final=privateArchiveFile(path,invalid)!
      if(hash.digest('hex')!==a.sha256||!sameArchiveInode(before,after)||!sameArchiveInode(after,final)||before.mtimeMs!==after.mtimeMs)invalid()
      loc.validate()
    } finally {closeSync(fd)}
  }
  /** Range reads reuse a full checksum only while the private immutable file's identity and timestamps match. */
  readRange(scope:ChunkScope,a:ExistingAttachment,offset:number,length:number,signal?:AbortSignal):Buffer {
    this.valid(a)
    if(!Number.isSafeInteger(offset)||offset<0||offset>a.size||!Number.isSafeInteger(length)||length<0||length>65536||offset+length>a.size)invalid()
    const loc=this.location(scope,false),path=join(loc.dir,`${a.sha256}.bin`)
    const named=privateArchiveFile(path,invalid)!
    if(named.size!==a.size)invalid()
    const key=JSON.stringify([scope.principal,scope.project,scope.source,a.sha256,a.size])
    const matches=(cached:NonNullable<ReturnType<typeof this.verified.get>>,stat:Stats)=>cached.ino===BigInt(stat.ino)&&cached.dev===BigInt(stat.dev)&&cached.size===stat.size&&cached.mtimeMs===stat.mtimeMs&&cached.ctimeMs===stat.ctimeMs
    let cached=this.verified.get(key)
    if(!cached||!matches(cached,named)){
      const checked=this.verifiedStat(scope,a)
      if(checked===null)throw new Error('unsafe converted attachment')
      cached={ino:BigInt(checked.ino),dev:BigInt(checked.dev),size:checked.size,mtimeMs:checked.mtimeMs,ctimeMs:checked.ctimeMs}
      if(this.verified.size>=128)this.verified.delete(this.verified.keys().next().value!)
      this.verified.set(key,cached)
    }
    signal?.throwIfAborted()
    const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW)
    try{
      const before=fstatSync(fd)
      if(!matches(cached,before)||!sameArchiveInode(before,named))invalid()
      const data=Buffer.alloc(length);let read=0
      while(read<length){signal?.throwIfAborted();const count=readSync(fd,data,read,length-read,offset+read);if(!count)invalid();read+=count}
      const after=fstatSync(fd),final=privateArchiveFile(path,invalid)!
      if(!matches(cached,after)||!matches(cached,final)||!sameArchiveInode(after,final))invalid()
      loc.validate();this.check(scope)
      return data
    }finally{closeSync(fd)}
  }
  async put(scope: ChunkScope, a: ExistingAttachment, source: AsyncIterable<Uint8Array>, signal?: AbortSignal): Promise<void> {
    this.valid(a)
    const loc=this.location(scope,true), path=join(loc.dir,`${a.sha256}.bin`)
    const existing=privateArchiveFile(path,invalid,true)
    if (existing && !this.verify(scope,a)) invalid()
    const temporary=join(loc.dir,`.attachment-${randomUUID()}`)
    const fd=openSync(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600)
    try {
      const hash=createHash('sha256');let size=0
      for await (const chunk of source) {
        signal?.throwIfAborted();loc.validate()
        if (!(chunk instanceof Uint8Array) || chunk.length > 65536 || size+chunk.length > a.size) invalid()
        hash.update(chunk);size+=chunk.length
        let offset=0
        while (offset < chunk.length) offset+=writeSync(fd,chunk,offset,chunk.length-offset)
      }
      if (size !== a.size || hash.digest('hex') !== a.sha256) invalid()
      fsyncSync(fd);loc.validate()
      try { linkSync(temporary,path) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !this.verify(scope,a)) throw error
      }
      loc.validate();syncChunkDirectory(loc.dir,loc.stat)
    } finally { closeSync(fd);try { unlinkSync(temporary) } catch { /* preserve original failure */ } }
    if (!this.verify(scope,a)) invalid()
  }
}
