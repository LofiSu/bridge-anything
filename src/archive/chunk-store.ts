import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, openSync, unlinkSync, writeSync, type Stats } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chunkHeaderSnapshot, ChunkHeaderError } from './chunk-store-header.ts'
import { syncChunkDirectory, privateArchiveFile, sameArchiveInode, privateArchiveDirectory, privateArchiveAncestors } from './chunk-store-fs.ts'
import { cleanJsonTokens, serializeJsonTokens, type JsonToken } from './json-stream.ts'

export interface ChunkScope { principal: string; project: string; source: string }
export interface ChunkStoreOptions {
  authorize: (scope: Readonly<ChunkScope>) => boolean
  maxBlobBytes?: number
  /** Per-validation WAL scan I/O budget in bytes; default 64 MiB, positive safe integer. */
  maxWalValidationBytes?: number
}
export interface ChunkRef { id: string; kind: 'text' | 'raw-json'; bytes: number; codeUnits?: number; sha256: string; tokenSha256?: string }
export type ChunkStoreErrorCode = 'forbidden' | 'invalid_input' | 'unsafe_store' | 'write_conflict' | 'blob_not_found' | 'budget_exceeded' | 'invalid_json' | 'cancelled' | 'storage_failed'
export class ChunkStoreError extends Error {
  readonly code: ChunkStoreErrorCode
  constructor(code: ChunkStoreErrorCode) { super(`Archive chunk store: ${code}`); this.name = 'ChunkStoreError'; this.code = code }
}
function fail(code: ChunkStoreErrorCode): never { throw new ChunkStoreError(code) }
function bounded(error: unknown): never { if (error instanceof ChunkStoreError) throw error; if(error instanceof ChunkHeaderError) fail(error.code); fail('storage_failed') }
const SIZE = 65536
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const hex = /^[0-9a-f]{64}$/
const digest = (b: string | Uint8Array) => createHash('sha256').update(b).digest('hex')
const schemas = [
 'CREATE TABLE identity (version INTEGER NOT NULL, scope TEXT NOT NULL)',
 "CREATE TABLE blobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, bytes INTEGER NOT NULL, count INTEGER NOT NULL, sha256 TEXT, tokenSha256 TEXT)",
 'CREATE TABLE chunks (blob TEXT NOT NULL REFERENCES blobs(id), ordinal INTEGER NOT NULL, data BLOB NOT NULL CHECK(length(data)>0 AND length(data)<=65536), sha256 TEXT NOT NULL, PRIMARY KEY(blob, ordinal))',
]
function missing(e: unknown) { return (e as NodeJS.ErrnoException).code === 'ENOENT' }
const file=(path:string,optional=false)=>privateArchiveFile(path,()=>fail('unsafe_store'),optional)
const same=sameArchiveInode
const directory=(path:string,create=false)=>privateArchiveDirectory(path,()=>fail('unsafe_store'),create)
const ancestors=(path:string)=>privateArchiveAncestors(path,()=>fail('unsafe_store'))
interface Location { path: string; dir: string; validate: () => void; sync: () => void }

/** Private, bounded, source-scoped blob storage. Stages and stale locks require explicit future recovery. */
export class ArchiveChunkStore {
  private readonly root: string
  private readonly options: ChunkStoreOptions
  private readonly budget: number
  private readonly walBudget: number
  constructor(root: string, options: ChunkStoreOptions) {
    if (typeof root !== 'string' || root.includes('\0') || !options || typeof options.authorize !== 'function') fail('invalid_input')
    this.root = resolve(root); this.options = options; this.budget = options.maxBlobBytes === undefined ? 8 * 1024 ** 3 : options.maxBlobBytes
    if (!Number.isSafeInteger(this.budget) || this.budget < 1) fail('invalid_input')
    this.walBudget=options.maxWalValidationBytes===undefined?64*1024**2:options.maxWalValidationBytes
    if(!Number.isSafeInteger(this.walBudget)||this.walBudget<1)fail('invalid_input')
  }
  private scope(input: ChunkScope): Readonly<ChunkScope> {
    if (!input || typeof input !== 'object') fail('invalid_input')
    const scope = { principal: input.principal, project: input.project, source: input.source }
    for (const value of Object.values(scope)) if (typeof value !== 'string' || !value.length || value.length > 4096 || value.includes('\0') || Buffer.from(value).toString() !== value) fail('invalid_input')
    return Object.freeze(scope)
  }
  private check(scope: Readonly<ChunkScope>, signal?: AbortSignal) {
    if (signal?.aborted) fail('cancelled')
    let authorized = false
    try { authorized = this.options.authorize(scope) === true } catch { fail('forbidden') }
    if (!authorized) fail('forbidden')
  }
  private location(scope: Readonly<ChunkScope>, create: boolean): Location {
    this.check(scope); ancestors(this.root); directory(this.root)
    const parts = [digest(scope.project), digest(scope.source), 'v2']
    let dir = this.root
    const dirs = [{path: dir, stat: lstatSync(dir)}]
    for (const part of parts) {
      dir = join(dir, part)
      try { directory(dir, create) } catch (e) { if (!create && missing(e)) fail('blob_not_found'); throw e }
      dirs.push({path: dir, stat:lstatSync(dir)})
    }
    const path = join(dir, 'chunks.sqlite')
    let databaseIdentity: Stats | undefined
    const validate = () => {
      this.check(scope); ancestors(this.root)
      for (const d of dirs) { directory(d.path); if (!same(d.stat,lstatSync(d.path))) fail('unsafe_store') }
      const currentDatabase = file(path,true)
      if (databaseIdentity && (!currentDatabase || !same(databaseIdentity,currentDatabase))) fail('unsafe_store')
      databaseIdentity ??= currentDatabase
      for (const suffix of ['-wal', '-shm', '-journal']) file(path + suffix, true)
      file(join(dir,'.chunk-writer'),true)
    }
    const sync = () => {
      validate()
      // Existing directories may be leftovers from a failed first publication.
      // Sync every captured parent, including the trusted root's project entry.
      for (const d of [...dirs].reverse()) syncChunkDirectory(d.path,d.stat)
      validate()
    }
    validate(); return {path,dir,validate,sync}
  }
  private open(scope: Readonly<ChunkScope>, loc: Location, write: boolean): DatabaseSync {
    loc.validate()
    let original = file(loc.path,true), created = false
    if (!original) {
      if (!write) fail('blob_not_found')
      const fd = openSync(loc.path,constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,0o600)
      original = fstatSync(fd); closeSync(fd); syncChunkDirectory(loc.dir,lstatSync(loc.dir)); created = true
    }
    let db: DatabaseSync | undefined
    let header: ReturnType<typeof chunkHeaderSnapshot> | undefined
    try {
      if (!created) header = chunkHeaderSnapshot(loc.path,loc.validate,this.walBudget)
      // Read-only validation precedes all persistent pragmas for an existing file.
      db = new DatabaseSync(header?.path ?? loc.path,{readOnly: !created})
      if (!same(original,file(loc.path)!)) fail('unsafe_store')
      if (!created) {
        db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA cache_size=-1024; PRAGMA mmap_size=0')
        const tables = db.prepare("SELECT substr(name,1,128) AS name,substr(sql,1,1024) AS sql,rootpage FROM sqlite_master WHERE type='table' ORDER BY name LIMIT 8").all()
        const roots: Record<string,number> = {identity:2,blobs:3,chunks:5}
        if (tables.length !== 3 || tables.some(r => typeof r.sql !== 'string' || !schemas.includes(r.sql) || r.rootpage!==roots[r.name as string])) fail('unsafe_store')
        const extras = db.prepare("SELECT substr(name,1,128) AS name,type,rootpage FROM sqlite_master WHERE type!='table' LIMIT 4").all()
        const indexes: Record<string,number> = {sqlite_autoindex_blobs_1:4,sqlite_autoindex_chunks_1:6}
        if (extras.length !== 2 || extras.some(r => r.type !== 'index' || r.rootpage!==indexes[r.name as string])) fail('unsafe_store')
        const ids = db.prepare("SELECT CASE WHEN typeof(version)='integer' AND version BETWEEN 0 AND 9007199254740991 THEN version ELSE NULL END AS version,substr(scope,1,131073) AS scope FROM identity LIMIT 2").all()
        if (ids.length !== 1 || ids[0]!.version !== 1 || ids[0]!.scope !== JSON.stringify({project:scope.project,source:scope.source})) fail('unsafe_store')
        if (Number(db.prepare('PRAGMA user_version').get()!.user_version) !== 1) fail('unsafe_store')
        loc.validate()
        db.close(); header!.dispose(); header = undefined
        db = new DatabaseSync(loc.path,{readOnly:!write})
        if (!write) { db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA cache_size=-1024; PRAGMA mmap_size=0'); loc.validate(); return db }
        if (!same(original,file(loc.path)!)) fail('unsafe_store')
      }
      if (created) db.exec('PRAGMA page_size=4096; PRAGMA auto_vacuum=NONE')
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA cache_size=-1024; PRAGMA mmap_size=0; PRAGMA wal_autocheckpoint=256')
      if (created) {
        db.exec('BEGIN IMMEDIATE')
        try { for (const sql of schemas) db.exec(sql); db.prepare('INSERT INTO identity VALUES (?,?)').run(1,JSON.stringify({project:scope.project,source:scope.source})); db.exec('PRAGMA user_version=1; COMMIT') }
        catch (e) { db.exec('ROLLBACK'); throw e }
        // Node has no reserve-bytes setter: refuse unsupported nonzero-reserve
        // SQLite builds and verify the fixed header layout before the first blob.
        const initialized = chunkHeaderSnapshot(loc.path,loc.validate,this.walBudget)
        initialized.dispose()
      }
      loc.validate(); syncChunkDirectory(loc.dir,lstatSync(loc.dir)); return db
    } catch (e) { db?.close(); throw e } finally { header?.dispose() }
  }
  private async *guard<T>(scope: Readonly<ChunkScope>, source: AsyncIterable<T>, signal?: AbortSignal): AsyncGenerator<T> {
    this.check(scope,signal)
    const it = source[Symbol.asyncIterator]()
    try { while (true) { this.check(scope,signal); const n = await it.next(); this.check(scope,signal); if(n.done) return; yield n.value; this.check(scope,signal) } }
    finally { try { await it.return?.() } catch { /* preserve bounded public failure */ } }
  }
  async putText(input: ChunkScope, chunks: AsyncIterable<string>, options: {signal?: AbortSignal} = {}): Promise<ChunkRef> {
    try {
      const scope = this.scope(input); this.check(scope,options.signal)
      const guarded = this.guard(scope,chunks,options.signal)
      const bytes = (async function* () { for await (const s of guarded) { if (typeof s !== 'string' || s.length > 16384) fail('invalid_input'); if(s.length) yield Buffer.from(s,'utf16le') } })()
      return await this.put(scope,'text',bytes,undefined,options.signal)
    } catch(e) { return bounded(e) }
  }
  async putRaw(input: ChunkScope, tokens: AsyncIterable<JsonToken>, options: {signal?: AbortSignal} = {}): Promise<ChunkRef> {
    try {
      const scope = this.scope(input); this.check(scope,options.signal)
      const hash = createHash('sha256').update('archive-json-token-utf16hex-v1\0')
      const cleaned = cleanJsonTokens(this.guard(scope,tokens,options.signal),{signal:options.signal})
      const self = this
      const fingerprinted = (async function* () {
        try {
          for await (const t of cleaned) {
            self.check(scope,options.signal)
            // Hex code units contain no delimiters: concatenation inside a string is segmentation independent.
            if (t.kind === 'string-chunk') hash.update(Buffer.from(t.value,'utf16le').toString('hex'))
            else if (t.kind === 'key') hash.update(`K:${t.value.length}:${Buffer.from(t.value,'utf16le').toString('hex')};`)
            else if (t.kind === 'number') hash.update(`N:${t.lexeme.length}:${t.lexeme};`)
            else if (t.kind === 'literal') hash.update(`L:${String(t.value)};`)
            else hash.update(`T:${t.kind};`)
            yield t
          }
        } catch(e) { if(e instanceof ChunkStoreError) throw e; if(options.signal?.aborted) fail('cancelled'); fail('invalid_json') }
      })()
      return await this.put(scope,'raw-json',serializeJsonTokens(fingerprinted,{signal:options.signal}),()=>hash.digest('hex'),options.signal)
    } catch(e) { return bounded(e) }
  }
  private async put(scope: Readonly<ChunkScope>, kind: ChunkRef['kind'], bytes: AsyncIterable<Uint8Array>, tokenHash?:()=>string, signal?: AbortSignal): Promise<ChunkRef> {
    let db: DatabaseSync | undefined, lock: Stats | undefined, lockPath: string | undefined, id: string | undefined
    try {
      this.check(scope,signal); const loc = this.location(scope,true); lockPath = join(loc.dir,'.chunk-writer')
      try { const fd = openSync(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,0o600); lock = fstatSync(fd); try { writeSync(fd,randomUUID()) } finally { closeSync(fd) } }
      catch(e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') fail('write_conflict'); throw e }
      const validate = () => { this.check(scope,signal); loc.validate(); if (!same(lock!,file(lockPath!)!)) fail('unsafe_store') }
      validate(); db = this.open(scope,loc,true); id = randomUUID()
      db.prepare('INSERT INTO blobs VALUES (?,?,?,0,0,NULL,NULL)').run(id,kind,'staging')
      const insert = db.prepare('INSERT INTO chunks VALUES (?,?,?,?)')
      const hash = createHash('sha256'); let total = 0, ordinal = 0
      // Fixed-size packing makes ordinal-derived byte ranges valid for all producer segmentations.
      let buffer = Buffer.alloc(SIZE), used = 0, batch = 0, transaction = false
      const flush = () => {
        validate()
        if(!transaction) { db!.exec('BEGIN IMMEDIATE'); transaction = true }
        const data = buffer.subarray(0,used); insert.run(id!,ordinal++,data,digest(data)); used = 0; batch++
        if(batch === 16) { db!.exec('COMMIT'); transaction = false; batch = 0; validate() }
      }
      try {
        for await (const data of this.guard(scope,bytes,signal)) {
          validate()
          if (!(data instanceof Uint8Array) || data.length > SIZE) fail('invalid_input')
          if(!Number.isSafeInteger(total + data.length) || total + data.length > this.budget) fail('budget_exceeded')
          total += data.length; hash.update(data)
          for(let offset=0;offset<data.length;) { const n=Math.min(SIZE-used,data.length-offset); buffer.set(data.subarray(offset,offset+n),used); used+=n; offset+=n; if(used===SIZE) flush() }
          validate()
        }
        if(used) flush()
        if(transaction) { db.exec('COMMIT'); transaction = false }
        validate()
        const ref: ChunkRef = {id,kind,bytes:total,sha256:hash.digest('hex'),...(kind==='text'?{codeUnits:total/2}:{tokenSha256:tokenHash!()})}
        db.exec('BEGIN IMMEDIATE'); transaction = true
        db.prepare("UPDATE blobs SET status='sealed',bytes=?,count=?,sha256=?,tokenSha256=? WHERE id=? AND status='staging'").run(total,ordinal,ref.sha256,ref.tokenSha256??null,id)
        validate(); loc.sync(); validate()
        db.exec('COMMIT'); transaction = false
        return ref
      } catch(e) { if(transaction) { try { db.exec('ROLLBACK') } catch { /* stage remains unreadable */ } } throw e }
    } catch(e) { return bounded(e) }
    finally {
      try { db?.close() } catch { /* do not expose SQLite diagnostics during cleanup */ }
      if(lock && lockPath) { try { const current = file(lockPath,true); if(current && same(lock,current)) unlinkSync(lockPath) } catch { /* never delete replaced/unsafe artifacts */ } }
    }
  }
  private metadata(db: DatabaseSync,id:string): ChunkRef {
    if(typeof id!=='string' || !uuid.test(id)) fail('invalid_input')
    // INTEGER affinity is not a type constraint. Gate all returned cells before
    // StatementSync can materialize an oversized TEXT/BLOB in numeric metadata.
    const valid="typeof(bytes)='integer' AND bytes BETWEEN 0 AND 9007199254740991 AND typeof(count)='integer' AND count BETWEEN 0 AND 9007199254740991 AND typeof(kind)='text' AND length(CAST(kind AS BLOB))<=16 AND typeof(sha256)='text' AND length(CAST(sha256 AS BLOB))<=64 AND (tokenSha256 IS NULL OR (typeof(tokenSha256)='text' AND length(CAST(tokenSha256 AS BLOB))<=64))"
    const r=db.prepare(`SELECT ${['kind','bytes','count','sha256','tokenSha256'].map(k=>`CASE WHEN ${valid} THEN ${k} ELSE NULL END AS ${k}`).join(',')} FROM blobs WHERE id=? AND status='sealed'`).get(id)
    if(!r) fail('blob_not_found')
    if((r.kind!=='text'&&r.kind!=='raw-json') || typeof r.bytes!=='number' || !Number.isSafeInteger(r.bytes) || r.bytes<0 || r.count!==Math.ceil(r.bytes/SIZE) || typeof r.sha256!=='string' || !hex.test(r.sha256) || (r.kind==='text' ? r.bytes%2!==0 || r.tokenSha256!==null : typeof r.tokenSha256!=='string' || !hex.test(r.tokenSha256))) fail('unsafe_store')
    return {id,kind:r.kind,bytes:r.bytes,sha256:r.sha256,...(r.kind==='text'?{codeUnits:r.bytes/2}:{tokenSha256:r.tokenSha256 as string})}
  }
  stat(input: ChunkScope,id:string):ChunkRef {
    let db: DatabaseSync | undefined
    try { const scope=this.scope(input); this.check(scope); const loc=this.location(scope,false); db=this.open(scope,loc,false); const ref=this.metadata(db,id); loc.validate(); return ref } catch(e) { return bounded(e) } finally { try { db?.close() } catch { /* bounded public errors only */ } }
  }
  private read(input:ChunkScope,id:string,kind:ChunkRef['kind'],offset:number,max:number,signal?:AbortSignal) {
    let db: DatabaseSync | undefined
    try {
      const scope=this.scope(input); this.check(scope,signal)
      if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(max)||max<1||max>(kind==='text'?32768:65536)) fail('invalid_input')
      const loc=this.location(scope,false); db=this.open(scope,loc,false); const ref=this.metadata(db,id)
      if(ref.kind!==kind) fail('invalid_input')
      const unit=kind==='text'?2:1, total=ref.bytes/unit
      if(offset>total) fail('invalid_input')
      const end=Math.min(total,offset+max), result=Buffer.alloc((end-offset)*unit)
      const startByte=offset*unit,endByte=end*unit
      for(let ordinal=Math.floor(startByte/SIZE);ordinal<Math.ceil(endByte/SIZE);ordinal++) {
        this.check(scope,signal); loc.validate()
        const row=db.prepare("SELECT CASE WHEN typeof(data)='blob' AND length(data)<=65536 THEN data ELSE NULL END AS data,CASE WHEN typeof(sha256)='text' AND length(CAST(sha256 AS BLOB))<=64 THEN sha256 ELSE NULL END AS sha256 FROM chunks WHERE blob=? AND ordinal=?").get(id,ordinal)
        if(!row || !(row.data instanceof Uint8Array) || row.data.length!==Math.min(SIZE,ref.bytes-ordinal*SIZE) || row.sha256!==digest(row.data)) fail('unsafe_store')
        const from=Math.max(startByte,ordinal*SIZE),to=Math.min(endByte,(ordinal+1)*SIZE)
        result.set(row.data.subarray(from-ordinal*SIZE,to-ordinal*SIZE),from-startByte)
      }
      this.check(scope,signal); loc.validate(); return {ref,result,offset,next:end===total?null:end}
    } catch(e) { return bounded(e) } finally { try { db?.close() } catch { /* bounded public errors only */ } }
  }
  readText(scope:ChunkScope,id:string,request:{offsetCodeUnits?:number;maxCodeUnits?:number;signal?:AbortSignal}={}) {
    if (!request || typeof request !== 'object') fail('invalid_input')
    const r=this.read(scope,id,'text',request.offsetCodeUnits===undefined?0:request.offsetCodeUnits,request.maxCodeUnits===undefined?16384:request.maxCodeUnits,request.signal)
    return {ref:r.ref,content:r.result.toString('utf16le'),offsetCodeUnits:r.offset,nextOffsetCodeUnits:r.next}
  }
  readRaw(scope:ChunkScope,id:string,request:{offsetBytes?:number;maxBytes?:number;signal?:AbortSignal}={}) {
    if (!request || typeof request !== 'object') fail('invalid_input')
    const r=this.read(scope,id,'raw-json',request.offsetBytes===undefined?0:request.offsetBytes,request.maxBytes===undefined?65536:request.maxBytes,request.signal)
    return {ref:r.ref,bytes:r.result,offsetBytes:r.offset,nextOffsetBytes:r.next}
  }
}
