import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { chmod, lstat, mkdtemp, open, realpath, rm, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface SnapshotOptions {
  temporaryRoot?: string
  maxBytes?: number
  maxAttempts?: number
  signal?: AbortSignal
  onProgress?: (copiedBytes: number, totalBytes: number) => void | Promise<void>
}
export interface DatabaseSnapshot {
  path: string
  revision: string
  bytes: number
  dispose(): Promise<void>
}
export class SnapshotError extends Error {}
export class SourceChanged extends SnapshotError {
  constructor() { super('SQLite source changed during snapshot; retry when stable') }
}
interface FileState { path: string; identity: string; size: number }
interface SourceState { root: string; identity: string; database: FileState; wal?: FileState }

function identity(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}
function cancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new SnapshotError('SQLite source snapshot cancelled')
}
async function directory(path: string): Promise<{ path: string; identity: string }> {
  const stat = await lstat(resolve(path), { bigint: true })
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new SnapshotError('unsafe SQLite source or temporary root')
  const canonical = await realpath(path)
  const canonicalStat = await lstat(canonical, { bigint: true })
  if (stat.dev !== canonicalStat.dev || stat.ino !== canonicalStat.ino) throw new SourceChanged()
  return { path: canonical, identity: `${canonical}:${stat.dev}:${stat.ino}` }
}
async function fileState(path: string, optional = false): Promise<FileState | undefined> {
  let stat
  try { stat = await lstat(path, { bigint: true }) } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isFile()) throw new SnapshotError('unsafe SQLite source file')
  if (stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new SnapshotError('SQLite source snapshot size limit exceeded')
  return { path, identity: identity(stat), size: Number(stat.size) }
}
async function capture(root: string, name: string): Promise<SourceState> {
  const base = await directory(root)
  // A private copy must never recover an active native rollback journal.
  // Even a persistent leftover journal is conservatively treated as busy.
  if (await fileState(join(base.path, name + '-journal'), true)) throw new SourceChanged()
  return { root: base.path, identity: base.identity, database: (await fileState(join(base.path, name)))!, wal: await fileState(join(base.path, name + '-wal'), true) }
}
function same(a: SourceState, b: SourceState): boolean {
  return a.identity === b.identity && a.database.identity === b.database.identity && a.wal?.identity === b.wal?.identity
}
async function ownedDirectory(parent: string) {
  const path = await mkdtemp(join(parent, 'bridge-sqlite-snapshot-'))
  await chmod(path, 0o700)
  const original = await lstat(path, { bigint: true })
  let disposed = false
  const validate = async () => {
    let current
    try { current = await lstat(path, { bigint: true }) } catch { throw new SnapshotError('SQLite snapshot directory changed') }
    if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== original.dev || current.ino !== original.ino || current.birthtimeNs !== original.birthtimeNs) throw new SnapshotError('SQLite snapshot directory changed')
  }
  return { path, original, validate, dispose: async () => {
    if (disposed) return
    let current
    try { current = await lstat(path, { bigint: true }) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { disposed = true; return }
      throw new SnapshotError('SQLite snapshot cleanup failed')
    }
    if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== original.dev || current.ino !== original.ino || current.birthtimeNs !== original.birthtimeNs) throw new SnapshotError('SQLite snapshot directory changed; cleanup refused')
    await rm(path, { recursive: true })
    disposed = true
  } }
}

export async function snapshotDatabase(root: string, databaseName: string, options: SnapshotOptions = {}): Promise<DatabaseSnapshot> {
  if (!databaseName || databaseName === '.' || databaseName === '..' || /[/\\\x00-\x1f]/.test(databaseName) || Buffer.byteLength(databaseName) > 255) throw new SnapshotError('invalid source database name')
  const maxBytes = options.maxBytes ?? 8 * 1024 ** 3
  const attempts = options.maxAttempts ?? 3
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isInteger(attempts) || attempts < 1 || attempts > 10) throw new SnapshotError('invalid SQLite snapshot limits')
  cancelled(options.signal)
  let temporary: { path: string; identity: string }
  try { temporary = await directory(options.temporaryRoot === undefined ? await realpath(tmpdir()) : options.temporaryRoot) } catch (error) {
    if (error instanceof SnapshotError) throw error
    throw new SnapshotError('SQLite temporary root unavailable')
  }
  for (let attempt = 0; attempt < attempts; attempt++) {
    let owned: Awaited<ReturnType<typeof ownedDirectory>> | undefined
    const handles: FileHandle[] = []
    const closeHandles = async () => {
      const closed = await Promise.allSettled(handles.splice(0).map(handle => handle.close()))
      if (closed.some(result => result.status === 'rejected')) throw new SnapshotError('SQLite snapshot close failed')
    }
    try {
      cancelled(options.signal)
      const source = await capture(root, databaseName)
      const inside = relative(source.root, temporary.path)
      if (inside === '' || (!inside.startsWith(`..${sep}`) && inside !== '..' && !isAbsolute(inside))) throw new SnapshotError('SQLite source and temporary roots must not overlap')
      const total = source.database.size + (source.wal?.size ?? 0)
      if (!Number.isSafeInteger(total) || total > maxBytes) throw new SnapshotError('SQLite source snapshot size limit exceeded')
      if (source.database.size < 16) throw new SnapshotError('invalid SQLite source header')
      owned = await ownedDirectory(temporary.path)
      const validateDestination = async () => {
        if ((await directory(temporary.path)).identity !== temporary.identity) throw new SnapshotError('SQLite temporary root changed')
        await owned!.validate()
      }
      await validateDestination()
      // Linux procfs anchors child opens to the held directory. Other platforms
      // require a trusted temporary parent during the short creation phase.
      let anchor = owned.path
      if (process.platform === 'linux') {
        const descriptor = await open(owned.path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
        handles.push(descriptor)
        const stat = await descriptor.stat({ bigint: true })
        if (stat.dev !== owned.original.dev || stat.ino !== owned.original.ino) throw new SnapshotError('SQLite snapshot directory changed')
        anchor = `/proc/self/fd/${descriptor.fd}`
      }
      const outputFiles = new Map<string, FileHandle>()
      // Open every output before calling user progress code. All later writes
      // use these handles, never a path whose ancestors might have changed.
      for (const name of source.wal ? ['history.db', 'history.db-wal'] : ['history.db']) {
        await validateDestination()
        const handle = await open(join(anchor, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
        handles.push(handle); outputFiles.set(name, handle)
        await validateDestination()
      }
      const revision = createHash('sha256').update(source.identity).update(databaseName)
      let copied = 0
      for (const [state, name, wal] of [
        [source.database, 'history.db', false],
        [source.wal, 'history.db-wal', true],
      ] as const) {
        if (!state) { revision.update('no-wal'); continue }
        let input: FileHandle | undefined
        const output = outputFiles.get(name)!
        try {
          try { input = await open(state.path, constants.O_RDONLY | constants.O_NOFOLLOW) } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new SourceChanged()
            if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw new SnapshotError('unsafe SQLite source file')
            throw error
          }
          const before = await input.stat({ bigint: true })
          if (!before.isFile() || identity(before) !== state.identity) throw new SourceChanged()
          const digest = createHash('sha256')
          const buffer = Buffer.alloc(64 * 1024)
          for (let offset = 0; offset < state.size;) {
            cancelled(options.signal)
            const length = Math.min(buffer.length, state.size - offset)
            const { bytesRead } = await input.read(buffer, 0, length, offset)
            if (!bytesRead) throw new SourceChanged()
            if (offset === 0) {
              if (!wal && (bytesRead < 16 || buffer.subarray(0, 16).toString('binary') !== 'SQLite format 3\x00')) throw new SnapshotError('invalid SQLite source header')
              if (wal && (state.size < 32 || bytesRead < 4 || ![0x377f0682, 0x377f0683].includes(buffer.readUInt32BE(0)))) throw new SnapshotError('invalid SQLite WAL header')
            }
            let written = 0
            while (written < bytesRead) {
              const result = await output.write(buffer, written, bytesRead - written, offset + written)
              if (!result.bytesWritten) throw new SnapshotError('SQLite snapshot disk write failed')
              written += result.bytesWritten
            }
            digest.update(buffer.subarray(0, bytesRead)); offset += bytesRead; copied += bytesRead
            await options.onProgress?.(copied, total)
            cancelled(options.signal)
            await validateDestination()
          }
          if (identity(await input.stat({ bigint: true })) !== state.identity) throw new SourceChanged()
          await output.sync()
          revision.update(name).update(digest.digest())
        } finally { await input?.close() }
      }
      let after
      try { after = await capture(root, databaseName) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new SourceChanged()
        throw error
      }
      if (!same(source, after)) throw new SourceChanged()
      cancelled(options.signal)
      await closeHandles()
      await validateDestination()
      return { path: join(owned.path, 'history.db'), revision: revision.digest('hex'), bytes: copied, dispose: owned.dispose }
    } catch (error) {
      await closeHandles().catch(() => {})
      await owned?.dispose()
      if (error instanceof SourceChanged && attempt + 1 < attempts) continue
      if (error instanceof SnapshotError) throw error
      throw new SnapshotError('SQLite source snapshot failed')
    }
  }
  throw new SourceChanged()
}
