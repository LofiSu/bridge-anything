import { realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

export function acquireWorkerLock(database: string): () => void {
  // A separate SQLite file keeps the worker lock independent of message and task writes.
  const lock = new DatabaseSync(`${realpathSync(database)}.worker-lock.sqlite`)
  try {
    lock.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
  } catch (error) {
    lock.close()
    if (error instanceof Error && 'errcode' in error && error.errcode === 5) {
      throw new Error('worker already running for this database')
    }
    throw error
  }
  return () => lock.close()
}
