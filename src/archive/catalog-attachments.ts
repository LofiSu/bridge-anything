import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readSync, unlinkSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { ChunkScope } from './chunk-store.ts'
import type { ExistingAttachment } from './catalog-types.ts'
import { privateArchiveAncestors, privateArchiveDirectory, privateArchiveFile, sameArchiveInode, syncChunkDirectory } from './chunk-store-fs.ts'

const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const maxBytes = 64 * 1024 * 1024
const invalid = () => { throw new Error('unsafe converted attachment') }
const hex = /^[a-f0-9]{64}$/

/** Immutable, content-addressed v2 files. A descriptor alone never authorizes a read. */
export class CatalogAttachmentStore {
  private readonly root: string
  private readonly authorize: (scope: Readonly<ChunkScope>) => boolean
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
  verify(scope: ChunkScope, a: ExistingAttachment): boolean {
    try {
      this.valid(a)
      const loc=this.location(scope,false), path=join(loc.dir,`${a.sha256}.bin`)
      const named=privateArchiveFile(path,invalid)!
      if (named.size !== a.size) return false
      const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW)
      try {
        const before=fstatSync(fd)
        if (!sameArchiveInode(named,before) || before.size !== a.size) return false
        const hash=createHash('sha256'), buffer=Buffer.allocUnsafe(65536)
        let offset=0
        while (offset < a.size) {
          const count=readSync(fd,buffer,0,Math.min(buffer.length,a.size-offset),offset)
          if (!count) return false
          hash.update(buffer.subarray(0,count)); offset+=count; loc.validate()
        }
        const after=fstatSync(fd), final=privateArchiveFile(path,invalid)!
        return hash.digest('hex')===a.sha256 && sameArchiveInode(before,after) && sameArchiveInode(after,final) &&
          before.size===after.size && before.mtimeMs===after.mtimeMs
      } finally { closeSync(fd) }
    } catch { return false }
  }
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
