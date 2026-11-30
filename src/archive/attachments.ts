import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'

export type AttachmentChunkReader = (offset: number, length: number) => Promise<{ totalSize: number; bytes: Buffer }>
export interface ArchivedAttachment { path: string; size: number; sha256: string }
const chunkSize = 4 * 1024 * 1024
const maxSize = 2 * 1024 ** 3

function privateEntry(path: string, directory: boolean, optional = false): boolean {
  let stat
  try { stat = lstatSync(path) } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile()) || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) throw new Error('unsafe attachment path')
  return true
}
function syncDirectory(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
function atomic(directory: string, path: string, value: unknown): void {
  privateEntry(path, false, true)
  const temporary = join(directory, `.metadata-${randomUUID()}`)
  try {
    const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
    try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(temporary, path); syncDirectory(directory)
  } finally { rmSync(temporary, { force: true }) }
}

export async function downloadAttachment(root: string, id: string, readChunk: AttachmentChunkReader): Promise<ArchivedAttachment> {
  privateEntry(root, true)
  const base = realpathSync(root)
  const directory = join(base, 'attachments')
  try { mkdirSync(directory, { mode: 0o700 }); syncDirectory(base) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  privateEntry(directory, true)
  const stem = createHash('sha256').update(id).digest('hex')
  const partial = join(directory, `${stem}.partial`)
  const checkpoint = join(directory, `${stem}.partial.json`)
  const metadata = join(directory, `${stem}.json`)
  for (const file of [partial, checkpoint, metadata]) privateEntry(file, false, true)
  const lock = join(directory, `${stem}.lock`)
  try { mkdirSync(lock, { mode: 0o700 }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('attachment writer already running; inspect stale lock before recovery')
    throw error
  }
  let fd: number | undefined
  let reset = false
  try {
    const head = await readChunk(0, 1)
    if (!Number.isSafeInteger(head.totalSize) || head.totalSize < 0 || head.totalSize > maxSize || head.bytes.length !== Math.min(1, head.totalSize)) throw new Error('attachment size limit or invalid header')
    let offset = 0
    let expectedHash: string | undefined
    const hasPartial = privateEntry(partial, false, true)
    if (privateEntry(checkpoint, false, true) && hasPartial) {
      const metaFd = openSync(checkpoint, constants.O_RDONLY | constants.O_NOFOLLOW)
      let value
      try {
        if (fstatSync(metaFd).size > 4096) throw new Error('invalid attachment checkpoint')
        value = JSON.parse(readFileSync(metaFd, 'utf8'))
      } finally { closeSync(metaFd) }
      if (value.version !== 1 || value.id !== stem || !Number.isSafeInteger(value.offset) || value.offset < 0 || value.offset > head.totalSize || !/^[a-f0-9]{64}$/.test(value.sha256)) throw new Error('invalid attachment checkpoint')
      if (value.totalSize !== head.totalSize) { reset = true; throw new Error('attachment source changed') }
      offset = value.offset; expectedHash = value.sha256
    }
    fd = openSync(partial, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
    if (!fstatSync(fd).isFile() || (fstatSync(fd).mode & 0o077)) throw new Error('unsafe attachment partial file')
    if (fstatSync(fd).size < offset) { reset = true; throw new Error('attachment checkpoint data changed') }
    // Discard bytes written after the last durable checkpoint, if a process crashed.
    ftruncateSync(fd, offset)
    const hash = createHash('sha256')
    const get = async (position: number, length: number) => {
      const part = await readChunk(position, length)
      if (part.totalSize !== head.totalSize || !part.bytes.length || part.bytes.length > length || position + part.bytes.length > head.totalSize || (position === 0 && part.bytes[0] !== head.bytes[0])) {
        reset = true; throw new Error('attachment source changed or invalid chunk')
      }
      return part.bytes
    }
    // The protocol exposes no source version/hash: revalidate every saved prefix
    // byte against the remote path before resuming, rather than trusting size alone.
    for (let verified = 0; verified < offset;) {
      const remote = await get(verified, Math.min(chunkSize, offset - verified))
      const local = Buffer.alloc(remote.length)
      if (readSync(fd, local, 0, local.length, verified) !== local.length || !local.equals(remote)) { reset = true; throw new Error('attachment source changed') }
      hash.update(local); verified += local.length
    }
    if (expectedHash && hash.copy().digest('hex') !== expectedHash) { reset = true; throw new Error('attachment checkpoint data changed') }
    while (offset < head.totalSize) {
      const bytes = await get(offset, Math.min(chunkSize, head.totalSize - offset))
      let written = 0
      while (written < bytes.length) {
        const count = writeSync(fd, bytes, written, bytes.length - written, offset + written)
        if (!count) throw new Error('attachment disk write failed')
        written += count
      }
      hash.update(bytes); offset += bytes.length
      fsyncSync(fd)
      atomic(directory, checkpoint, { version: 1, id: stem, totalSize: head.totalSize, offset, sha256: hash.copy().digest('hex') })
    }
    fsyncSync(fd); closeSync(fd); fd = undefined
    const sha256 = hash.digest('hex')
    // An existing good file stays intact until the replacement is fully verified.
    const final = join(directory, `${sha256}.bin`)
    privateEntry(final, false, true)
    renameSync(partial, final); syncDirectory(directory)
    atomic(directory, metadata, { version: 1, size: offset, sha256 })
    rmSync(checkpoint, { force: true }); syncDirectory(directory)
    return { path: `attachments/${sha256}.bin`, size: offset, sha256 }
  } finally {
    if (fd !== undefined) closeSync(fd)
    if (reset) { rmSync(partial, { force: true }); rmSync(checkpoint, { force: true }) }
    rmSync(lock, { recursive: true })
  }
}
