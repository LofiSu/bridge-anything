import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { snapshotDatabase } from '../src/archive/sqlite-snapshot.ts'

function fixture(wal = true) {
  const base = mkdtempSync(join(tmpdir(), 'bridge-snapshot-test-'))
  const source = join(base, 'source'); const work = join(base, 'work')
  mkdirSync(source); mkdirSync(work); chmodSync(work, 0o700)
  const path = join(source, 'state.db')
  const writer = new DatabaseSync(path)
  writer.exec(`PRAGMA journal_mode=${wal ? 'WAL' : 'DELETE'}; PRAGMA wal_autocheckpoint=0; CREATE TABLE messages(id INTEGER PRIMARY KEY, content TEXT); INSERT INTO messages VALUES (1, 'first')`)
  return { base, source, work, path, writer, close: () => { writer.close(); rmSync(base, { recursive: true, force: true }) } }
}
function rows(path: string): string[] {
  const reader = new DatabaseSync(path, { readOnly: true })
  try { return reader.prepare('SELECT content FROM messages ORDER BY id').all().map(row => String(row.content)) } finally { reader.close() }
}
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

test('snapshot preserves WAL-only commits, stays private and never writes source files', async () => {
  const f = fixture()
  try {
    const before = readdirSync(f.source).sort()
    const hashes = before.map(name => hash(join(f.source, name)))
    const result = await snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work })
    try {
      assert.deepEqual(rows(result.path), ['first'])
      assert.equal(statSync(dirname(result.path)).mode & 0o777, 0o700)
      assert.equal(statSync(result.path).mode & 0o777, 0o600)
      assert.ok(result.bytes > 0); assert.match(result.revision, /^[a-f0-9]{64}$/)
      assert.deepEqual(readdirSync(f.source).sort(), before)
      assert.deepEqual(before.map(name => hash(join(f.source, name))), hashes)
      f.writer.exec("INSERT INTO messages VALUES (2, 'later')")
      assert.deepEqual(rows(result.path), ['first'])
    } finally { await result.dispose(); await result.dispose() }
    assert.deepEqual(readdirSync(f.work), [])
  } finally { f.close() }
})

test('snapshot supports a database without WAL and changes revision when committed source bytes change', async () => {
  const f = fixture(false)
  try {
    const first = await snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work })
    const same = await snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work })
    try {
      assert.equal(same.revision, first.revision)
      assert.deepEqual(rows(same.path), ['first'])
      f.writer.exec("INSERT INTO messages VALUES (2, 'second')")
      const changed = await snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work })
      try { assert.notEqual(changed.revision, first.revision); assert.deepEqual(rows(changed.path), ['first', 'second']) } finally { await changed.dispose() }
    } finally { await first.dispose(); await same.dispose() }
  } finally { f.close() }
})

test('snapshot detects a source changed during copying, cleans failed attempts and retries coherently', async () => {
  const f = fixture()
  let changed = false
  try {
    const result = await snapshotDatabase(f.source, 'state.db', {
      temporaryRoot: f.work,
      onProgress: () => { if (!changed) { changed = true; f.writer.exec("INSERT INTO messages VALUES (2, 'during copy')") } },
    })
    try { assert.deepEqual(rows(result.path), ['first', 'during copy']); assert.equal(readdirSync(f.work).length, 1) } finally { await result.dispose() }
  } finally { f.close() }
})

test('snapshot reports source churn after bounded attempts and leaves no partial snapshots', async () => {
  const f = fixture()
  let id = 1
  try {
    await assert.rejects(snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work, maxAttempts: 1,
      onProgress: () => f.writer.exec(`INSERT INTO messages VALUES (${++id}, 'changed')`),
    }), /changed/)
    assert.deepEqual(readdirSync(f.work), [])
  } finally { f.close() }
})

test('snapshot cancellation and copy limits clean owned temporary state', async () => {
  const f = fixture()
  try {
    const controller = new AbortController()
    await assert.rejects(snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work, signal: controller.signal, onProgress: () => controller.abort('private cancellation reason') }), error => {
      assert.match((error as Error).message, /cancelled/); assert.doesNotMatch((error as Error).message, /private/); return true
    })
    assert.deepEqual(readdirSync(f.work), [])
    await assert.rejects(snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work, maxBytes: 1 }), /size limit/)
    assert.deepEqual(readdirSync(f.work), [])
  } finally { f.close() }
})

test('snapshot rejects traversal, source links, WAL links and destinations inside source roots', async () => {
  const f = fixture(false)
  try {
    await assert.rejects(snapshotDatabase(f.source, '../state.db', { temporaryRoot: f.work }), /database name/)
    const link = join(f.source, 'linked.db'); symlinkSync(f.path, link)
    await assert.rejects(snapshotDatabase(f.source, 'linked.db', { temporaryRoot: f.work }), /unsafe/)
    symlinkSync(f.path, f.path + '-wal')
    await assert.rejects(snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work }), /unsafe/)
    rmSync(f.path + '-wal')
    await assert.rejects(snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.source }), /overlap/)
    const sourceLink = join(f.base, 'source-link'); symlinkSync(f.source, sourceLink)
    await assert.rejects(snapshotDatabase(sourceLink, 'state.db', { temporaryRoot: f.work }), /unsafe/)
    assert.deepEqual(readdirSync(f.work), [])
  } finally { f.close() }
})

test('disposal refuses a replacement directory and never deletes unrelated files', async () => {
  const f = fixture(false)
  try {
    const result = await snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work })
    const path = dirname(result.path)
    renameSync(path, path + '-moved'); mkdirSync(path); writeFileSync(join(path, 'unrelated'), 'keep')
    await assert.rejects(result.dispose(), /changed/)
    assert.equal(readFileSync(join(path, 'unrelated'), 'utf8'), 'keep')
    assert.ok(existsSync(path + '-moved'))
    assert.ok(lstatSync(path).isDirectory())
  } finally { f.close() }
})

test('snapshot refuses a rollback journal rather than exposing uncommitted native state', async () => {
  const f = fixture(false)
  try {
    f.writer.exec("BEGIN IMMEDIATE; INSERT INTO messages VALUES (2, 'uncommitted')")
    assert.ok(existsSync(f.path + '-journal'))
    await assert.rejects(snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work, maxAttempts: 1 }), /journal|changed/)
    assert.deepEqual(readdirSync(f.work), [])
  } finally { f.writer.exec('ROLLBACK'); f.close() }
})

test('replacing an owned output directory cannot redirect WAL writes into the source', async () => {
  const f = fixture()
  const before = readdirSync(f.source).sort()
  const hashes = before.map(name => hash(join(f.source, name)))
  let swapped = false
  try {
    await assert.rejects(snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work, onProgress: () => {
      if (swapped) return
      const output = join(f.work, readdirSync(f.work)[0])
      renameSync(output, output + '-moved'); symlinkSync(f.source, output); swapped = true
    } }), /changed/)
    assert.deepEqual(readdirSync(f.source).sort(), before)
    assert.deepEqual(before.map(name => hash(join(f.source, name))), hashes)
    assert.equal(existsSync(join(f.source, 'history.db-wal')), false)
  } finally { f.close() }
})

test('snapshot cleans a progress callback failure without exposing callback diagnostics', async () => {
  const f = fixture()
  try {
    await assert.rejects(snapshotDatabase(f.source, 'state.db', { temporaryRoot: f.work, onProgress: () => { throw new Error('private callback context') } }), error => {
      assert.equal((error as Error).message, 'SQLite source snapshot failed'); return true
    })
    assert.deepEqual(readdirSync(f.work), [])
  } finally { f.close() }
})

test('default OS temporary-directory aliases are canonicalized but explicit temporary and source links stay forbidden', async () => {
  const f = fixture(false)
  const alias = join(f.base, 'os-temp-alias')
  symlinkSync(f.work, alias)
  try {
    const { spawnSync } = await import('node:child_process')
    const moduleUrl = new URL('../src/archive/sqlite-snapshot.ts', import.meta.url).href
    const script = `import {snapshotDatabase} from ${JSON.stringify(moduleUrl)}; const value = await snapshotDatabase(process.argv[1], 'state.db'); await value.dispose(); console.log('default-alias-ok')`
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, f.source], { env: { ...process.env, TMPDIR: alias, TMP: alias, TEMP: alias }, encoding: 'utf8', timeout: 10_000 })
    assert.equal(child.status, 0, child.stderr)
    assert.match(child.stdout, /default-alias-ok/)
    assert.deepEqual(readdirSync(f.work), [])
    await assert.rejects(snapshotDatabase(f.source, 'state.db', { temporaryRoot: alias }), /unsafe/)
    const sourceAlias = join(f.base, 'source-alias'); symlinkSync(f.source, sourceAlias)
    await assert.rejects(snapshotDatabase(sourceAlias, 'state.db', { temporaryRoot: f.work }), /unsafe/)
  } finally { f.close() }
})
