import { constants, closeSync, fstatSync, fsyncSync, lstatSync, openSync, type Stats } from 'node:fs'

/** Sync only an owner-owned directory opened without following links. No permission repair. */
export function syncChunkDirectory(path: string, expected: Stats): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    const current = fstatSync(fd), named = lstatSync(path)
    if (!current.isDirectory() || current.uid !== process.getuid?.() || (current.mode & 0o777) !== 0o700 || current.dev !== expected.dev || current.ino !== expected.ino || named.dev !== current.dev || named.ino !== current.ino) throw new Error('unsafe directory synchronization')
    fsyncSync(fd)
  } finally { closeSync(fd) }
}
