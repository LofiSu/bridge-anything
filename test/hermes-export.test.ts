import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { hermesPage } from '../src/archive/hermes.ts'
import { ExportService } from '../src/archive/export.ts'
function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'hermes-test-'))
  for (const name of ['source', 'archive', 'work']) { mkdirSync(join(base, name)); chmodSync(join(base, name), 0o700) }
  const source = join(base, 'source'), work = join(base, 'work')
  const db = new DatabaseSync(join(source, 'state.db'))
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT, model_config TEXT, parent_session_id TEXT, total_tokens INTEGER);
    CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL, tool_calls TEXT, tool_call_id TEXT, reasoning TEXT, api_content TEXT, hidden INTEGER, model_only INTEGER, rewound INTEGER);
    INSERT INTO sessions VALUES ('a','A','{"nested":{"api_key":"secret","endpoint":"private"},"max_tokens":400}',NULL,12),('b','B','broken-secret', 'a',13);`)
  const insert = db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
  insert.run(1, 'a', 'custom-role', '\x00json:[{"type":"text","text":"hello"}]', 20.125, '[{"id":"t"}]', null, 'thinking', 'replay', 1, 1, 1)
  insert.run(2, 'a', 'tool', '\x00json:broken', 10.25, null, 't', null, null, 0, 0, 0)
  insert.run(3, 'b', 'user', 'secret text retained', null, null, null, null, null, 0, 0, 0)
  insert.run(4, 'b', 'assistant', '\x00json:' + JSON.stringify('\x00json:literal'), 30, null, null, null, null, 0, 0, 0)
  insert.run(5, 'b', 'tool', null, 31, null, null, null, null, 0, 0, 0)
  db.exec(`ALTER TABLE messages ADD COLUMN display_identity BLOB; ALTER TABLE messages ADD COLUMN active INTEGER; ALTER TABLE messages ADD COLUMN compacted INTEGER; ALTER TABLE messages ADD COLUMN _compressed_summary INTEGER; ALTER TABLE messages ADD COLUMN absorbed_message_uids TEXT; ALTER TABLE messages ADD COLUMN codex_message_items TEXT;
    UPDATE messages SET display_identity=x'00ff01', active=0, compacted=1, _compressed_summary=1, absorbed_message_uids='["old"]', codex_message_items='replay-items' WHERE id=1;`)
  return { base, source, work, db, close() { db.close(); rmSync(base, { recursive: true, force: true }) } }
}
const hashes = (root: string) => readdirSync(root).sort().map(name => [name, createHash('sha256').update(readFileSync(join(root, name))).digest('hex')])
test('Hermes reads WAL physical history, decodes content, sanitizes configuration and cleans snapshots', async () => {
  const f = fixture()
  try {
    const before = hashes(f.source)
    const page = await hermesPage(f.source, 'source-key', 1, undefined, { temporaryRoot: f.work })
    assert.equal(page.total, 2); assert.ok(page.nextCursor)
    const a = page.conversations[0]
    assert.deepEqual(a.messages.map(m => m.id), ['1', '2'])
    assert.deepEqual(a.messages.map(m => m.timestamp), ['1970-01-01T00:00:20.125Z','1970-01-01T00:00:10.250Z'])
    assert.equal(a.messages[0].role, 'custom-role'); assert.equal(a.messages[0].content, 'hello')
    assert.match(JSON.stringify(a.raw), /physical-all/); assert.match(JSON.stringify(a.raw), /REDACTED/)
    assert.doesNotMatch(JSON.stringify(a.raw), /secret|private/); assert.match(JSON.stringify(a.raw), /max_tokens.*400/)
    assert.match(JSON.stringify(a.messages[0].raw), /thinking/); assert.match(JSON.stringify(a.messages[0].raw), /rewound/)
    assert.match(JSON.stringify(a.messages[0].raw), /AP8B/); assert.match(JSON.stringify(a.messages[0].raw), /replay-items/); assert.match(JSON.stringify(a.messages[0].raw), /compacted/); assert.match(JSON.stringify(a.messages[0].raw), /old/)
    assert.equal(a.messages[1].content, '\x00json:broken'); assert.match(JSON.stringify(a.messages[1].raw), /malformed/)
    await assert.rejects(hermesPage(f.source, 'different-source', 1, page.nextCursor!, { temporaryRoot: f.work }), /stale/)
    const b = await hermesPage(f.source, 'source-key', 1, page.nextCursor!, { temporaryRoot: f.work })
    assert.doesNotMatch(JSON.stringify(b), /broken-secret/); assert.equal(b.conversations[0].messages[0].content, 'secret text retained')
    assert.equal(b.conversations[0].messages[1].content, '\x00json:literal'); assert.equal(b.conversations[0].messages[2].content, '')
    assert.deepEqual(hashes(f.source), before); assert.deepEqual(readdirSync(f.work), [])
    f.db.exec("INSERT INTO sessions(id) VALUES ('c')")
    await assert.rejects(hermesPage(f.source, 'source-key', 1, page.nextCursor!, { temporaryRoot: f.work }), /stale/)
  } finally { f.close() }
})
test('Hermes enforces bounds and cancellation and rejects wrong schemas without leaving snapshots', async () => {
  const f = fixture()
  try {
    await assert.rejects(hermesPage(f.source, 's', 1, undefined, { temporaryRoot: f.work, maxMessages: 1 }), /limit/)
    await assert.rejects(hermesPage(f.source, 's', 1, undefined, { temporaryRoot: f.work, maxSessions: 1 }), /limit/)
    await assert.rejects(hermesPage(f.source, 's', 1, undefined, { temporaryRoot: f.work, maxConversationBytes: 1 }), /limit/)
    await assert.rejects(hermesPage(f.source, 's', 1, undefined, { temporaryRoot: f.work, signal: AbortSignal.abort() }), /cancel/)
    const controller = new AbortController()
    await assert.rejects(hermesPage(f.source, 's', 1, undefined, { temporaryRoot: f.work, signal: controller.signal, onProgress: () => controller.abort() }), /cancel/)
    f.db.exec('DROP TABLE messages')
    await assert.rejects(hermesPage(f.source, 's', 1, undefined, { temporaryRoot: f.work }), /schema/)
    assert.deepEqual(readdirSync(f.work), [])
  } finally { f.close() }
})
test('Hermes asynchronous service authorizes first, deduplicates repeat exports and refuses sync JSONL inventory', async () => {
  const f = fixture()
  try {
    const service = new ExportService(join(f.base,'archive'), { owner: ['p'] }, { h: { project: 'p', kind: 'hermes', root: f.source } })
    await assert.rejects(service.exportPage('other','p','h'), /forbidden/)
    assert.throws(() => service.run('owner','p','h'), /asynchronous/)
    const first = await service.exportPage('owner','p','h')
    assert.equal(first.exported.length, 2); assert.deepEqual(first.errors, [])
    await service.exportPage('owner','p','h')
    assert.equal(service.list('owner','p','h').conversations.length, 2)
    assert.equal(service.read('owner','p','h',first.exported[0].id).messageCount, 2)
  } finally { f.close() }
})

test('Hermes CLI accepts a named database source and never accepts caller paths', async () => {
  const f = fixture()
  try {
    const config = join(f.base, 'bridge.json')
    writeFileSync(config, JSON.stringify({ database: 'bridge.sqlite', grants: { owner: ['p'] }, archive: { root: 'archive', sources: { h: { project: 'p', kind: 'hermes', root: 'source' } } } }))
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
    const call = async (tool: string, args: object) => JSON.parse((await promisify(execFile)(process.execPath, [cli, 'call', config, 'owner', tool, JSON.stringify(args)], { timeout: 10000 })).stdout)
    assert.equal((await call('export_sources', { project: 'p' })).sources[0].kind, 'hermes')
    assert.equal((await call('export_run', { project: 'p', source: 'h' })).exported.length, 2)
    await assert.rejects(call('export_run', { project: 'p', source: f.source }), /forbidden/)
    const service = new ExportService(join(f.base,'archive'), { owner: ['p'] }, { h: { project: 'p', kind: 'hermes', root: join(f.base, 'missing') } })
    await assert.rejects(service.exportPage('outsider','p','h'), /forbidden/)
    await assert.rejects(service.exportPage('owner','wrong','h'), /forbidden/)
  } finally { f.close() }
})
