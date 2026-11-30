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
    assert.equal((await hermesPage(f.source, 's', 1, undefined, { temporaryRoot: f.work, maxMessages: 1 })).errors[0].code, 'source_limit_exceeded')
    await assert.rejects(hermesPage(f.source, 's', 1, undefined, { temporaryRoot: f.work, maxSessions: 1 }), /limit/)
    assert.equal((await hermesPage(f.source, 's', 1, undefined, { temporaryRoot: f.work, maxConversationBytes: 1 })).errors[0].code, 'source_limit_exceeded')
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

test('Hermes configuration containers and key spellings are scrubbed before adapter and persisted output', async () => {
  const f = fixture()
  try {
    const settings = { env: { CUSTOM: 'ENV_CANARY' }, headers: { 'X-Custom': 'HEADER_CANARY' }, extra_headers: ['EXTRA_CANARY'], docker_env: ['DENV_CANARY'], docker_extra_args: ['-e','CUSTOM=DOCKER_CANARY'], terminal_docker_env: { CUSTOM: 'TENV_CANARY' }, terminal_docker_extra_args: ['TARGS_CANARY'], 'access.token': 'DOT_CANARY', accessToken: 'CAMEL_CANARY', 'access-token': 'HYPHEN_CANARY', nested: [{ apiKeyEnv: 'REF_CANARY', baseURL: 'URL_CANARY' }], max_tokens: 99, _branched_from: 'parent-safe' }
    for (const key of ['extraHeaders', 'docker-env', 'docker.extra.args', 'terminalDockerEnv', 'terminal-docker-extra-args']) Object.assign(settings, { [key]: { CUSTOM: 'VARIANT_CANARY' } })
    f.db.prepare('UPDATE sessions SET model_config=? WHERE id=?').run(JSON.stringify(settings), 'a')
    const page = await hermesPage(f.source, 's', 1)
    assert.doesNotMatch(JSON.stringify(page), /CANARY/)
    assert.match(JSON.stringify(page), /parent-safe/); assert.match(JSON.stringify(page), /max_tokens.*99/)
    const service = new ExportService(join(f.base,'archive'), { owner: ['p'] }, { h: { project: 'p', kind: 'hermes', root: f.source } })
    await service.exportPage('owner','p','h')
    const scan = (path: string): void => { for (const entry of readdirSync(path, { withFileTypes: true })) { const child = join(path,entry.name); if (entry.isDirectory()) scan(child); else assert.doesNotMatch(readFileSync(child,'utf8'), /CANARY/) } }
    scan(join(f.base,'archive'))
  } finally { f.close() }
})
test('Hermes isolates invalid and oversized sessions and advances past inspected sessions', async () => {
  const f = fixture()
  try {
    f.db.exec("UPDATE messages SET timestamp='invalid' WHERE session_id='b'; INSERT INTO sessions(id) VALUES ('c')")
    const service = new ExportService(join(f.base,'archive'), { owner: ['p'] }, { h: { project: 'p', kind: 'hermes', root: f.source } })
    const page = await service.exportPage('owner','p','h',2)
    assert.deepEqual(page.exported.map(item => item.id), ['a']); assert.deepEqual(page.errors, [{ file: 'b', code: 'invalid_source' }]); assert.ok(page.nextCursor)
    assert.deepEqual((await service.exportPage('owner','p','h',2,page.nextCursor!)).exported.map(item => item.id), ['c'])
    f.db.exec("UPDATE messages SET timestamp=1 WHERE session_id='b'")
    f.db.prepare('UPDATE messages SET content=? WHERE id=3').run('x'.repeat(1_400_000))
    const oversized = await service.exportPage('owner','p','h',2)
    assert.deepEqual(oversized.exported.map(item => item.id), ['a']); assert.deepEqual(oversized.errors, [{ file: 'b', code: 'source_limit_exceeded' }]); assert.ok(oversized.nextCursor)
    const bounded = await hermesPage(f.source,'s',2,undefined,{ maxMessages: 2 })
    assert.deepEqual(bounded.conversations.map(item => item.id), ['a']); assert.deepEqual(bounded.errors, [{ file: 'b', code: 'source_limit_exceeded' }])
  } finally { f.close() }
})
test('Hermes preflights selected SQLite payload sizes before extraction and avoids byte-array JSON expansion', async () => {
  const f = fixture()
  const original = DatabaseSync.prototype.prepare
  const queries: string[] = []
  DatabaseSync.prototype.prepare = function(sql: string) { queries.push(sql); return original.call(this, sql) }
  try {
    f.db.prepare('UPDATE sessions SET model_config=? WHERE id=?').run('x'.repeat(2000),'a')
    const page = await hermesPage(f.source,'s',1,undefined,{ maxConversationBytes: 1024 })
    assert.deepEqual(page.conversations, []); assert.deepEqual(page.errors, [{ file: 'a', code: 'source_limit_exceeded' }])
    assert.equal(queries.some(sql => sql.startsWith('SELECT CAST("id" AS BLOB) AS "id","title"')), false)
    assert.ok(queries.some(sql => sql.includes('length(CAST(')))
    f.db.exec("UPDATE sessions SET model_config='{}' WHERE id='a'; UPDATE messages SET content='plain', reasoning='tiny' WHERE session_id='a'")
    f.db.prepare('UPDATE messages SET content=? WHERE id=1').run('é'.repeat(1000))
    const small = await hermesPage(f.source,'s',1,undefined,{ maxConversationBytes: 100000 })
    assert.equal(small.conversations.length,1); assert.equal(small.errors.length,0)
    assert.equal(small.conversations[0].messages[0].content, 'é'.repeat(1000))
    f.db.prepare('UPDATE messages SET reasoning=? WHERE id=1').run('x'.repeat(2000))
    queries.length=0
    const big = await hermesPage(f.source,'s',1,undefined,{ maxConversationBytes: 1024 })
    assert.equal(big.errors[0].code,'source_limit_exceeded')
    assert.equal(queries.some(sql => sql.startsWith('SELECT "id",CAST("session_id" AS BLOB)')), false)
  } finally { DatabaseSync.prototype.prepare = original; f.close() }
})

test('Hermes preserves safe token counters while recursively filtering usage credentials and references', async () => {
  const f = fixture()
  try {
    const input = { token_count: 123, tokenLimit: 456, token_usage: { input: 7, output: 8, details: { cached: 2, accessToken: 'USAGE_CANARY' }, headers: { Custom: 'HEADER_CANARY' }, note: 'OPAQUE_CANARY' }, max_tokens: 99, total_tokens: 15, token_count_env: 'REF_CANARY', nested: { token_count: 'COUNT_CANARY', token_limit: { api_key: 'LIMIT_CANARY' }, tokenUsage: { input: 4, token: 'TOKEN_CANARY' } } }
    f.db.prepare('UPDATE sessions SET model_config=? WHERE id=?').run(JSON.stringify(input), 'a')
    const expected = { token_count: 123, tokenLimit: 456, token_usage: { input: 7, output: 8, details: { cached: 2, accessToken: '[REDACTED]' }, headers: '[REDACTED]', note: '[REDACTED]' }, max_tokens: 99, total_tokens: 15, token_count_env: '[REDACTED]', nested: { token_count: '[REDACTED]', token_limit: '[REDACTED]', tokenUsage: { input: 4, token: '[REDACTED]' } } }
    const page = await hermesPage(f.source,'s',1)
    assert.deepEqual((page.conversations[0].raw as { session: { model_config: unknown } }).session.model_config, expected)
    const service = new ExportService(join(f.base,'archive'), { owner: ['p'] }, { h: { project: 'p', kind: 'hermes', root: f.source } })
    await service.exportPage('owner','p','h')
    let rawFound = false
    const scan = (path: string): void => { for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name)
      if (entry.isDirectory()) scan(child)
      else {
        const text = readFileSync(child, 'utf8'); assert.doesNotMatch(text, /CANARY/)
        if (entry.name.endsWith('.json') && entry.name !== 'archive.json') {
          const raw = JSON.parse(text)
          if (raw.nativeConversationId === 'a') { assert.deepEqual(raw.session.model_config, expected); rawFound = true }
        }
      }
    } }
    scan(join(f.base,'archive')); assert.equal(rawFound, true)
  } finally { f.close() }
})

test('Hermes rejects NUL and invalid UTF-8 identities without aliasing Unicode sessions or persisted records', async () => {
  const f = fixture()
  try {
    f.db.exec('DELETE FROM messages; DELETE FROM sessions')
    const sessions = f.db.prepare('INSERT INTO sessions(id,title,model_config) VALUES (CAST(? AS TEXT),?,?)')
    const messages = f.db.prepare('INSERT INTO messages(id,session_id,role,content,timestamp) VALUES (?,CAST(? AS TEXT),?,?,?)')
    const identities = [Buffer.from('a'), Buffer.from('a\x00other'), Buffer.from([0x61,0x80]), Buffer.from([0x61,0x81]), Buffer.from('会話-🌙'), Buffer.from('\ufeffa')]
    for (const [i,id] of identities.entries()) { sessions.run(id, `session-${i}`, '{}'); messages.run(i+1,id,'user',`message-${i}`,1) }
    const page = await hermesPage(f.source,'s',10)
    const expected = new Map([['a','message-0'],['会話-🌙','message-4'],['\ufeffa','message-5']])
    assert.equal(page.errors.length,3); assert.ok(page.errors.every(error => error.code === 'invalid_source'))
    assert.equal(new Set(page.errors.map(error => error.file)).size,3)
    assert.equal(page.conversations.length,3)
    for (const item of page.conversations) { assert.equal(item.messages.length,1); assert.equal(item.messages[0].content,expected.get(item.id)); assert.equal((item.messages[0].raw as { session_id: unknown }).session_id,item.id) }
    const service = new ExportService(join(f.base,'archive'), { owner: ['p'] }, { h: { project: 'p', kind: 'hermes', root: f.source } })
    const exported = await service.exportPage('owner','p','h',10)
    assert.equal(exported.exported.length,3); assert.equal(exported.errors.length,3)
    assert.equal(service.list('owner','p','h').conversations.length,3)
    for (const [id,text] of expected) assert.deepEqual(service.read('owner','p','h',id).messages.map(message => message.content),[text])
    const scan = (path: string): void => { for (const entry of readdirSync(path,{withFileTypes:true})) {
      const child = join(path,entry.name)
      if (entry.isDirectory()) scan(child)
      else assert.doesNotMatch(readFileSync(child,'utf8'), /message-[123]/)
    } }
    scan(join(f.base,'archive'))
  } finally { f.close() }
})
test('Hermes foreign-key identities never match another session through text collation or lossy conversion', async () => {
  const f = fixture()
  try {
    f.db.exec(`DELETE FROM messages; DROP TABLE sessions;
      CREATE TABLE sessions(id TEXT COLLATE NOCASE PRIMARY KEY, model_config TEXT);
      INSERT INTO sessions VALUES ('a','{}');
      INSERT INTO messages(id,session_id,role,content,timestamp) VALUES (1,'A','user','wrong-session',1)`)
    await assert.rejects(hermesPage(f.source,'s',1), /identity/)
    f.db.exec("DELETE FROM messages; DELETE FROM sessions; INSERT INTO sessions VALUES ('a�','{}'); INSERT INTO messages(id,session_id,role,content,timestamp) VALUES (1,CAST(x'6180' AS TEXT),'user','invalid-foreign-key',1)")
    await assert.rejects(hermesPage(f.source,'s',1), /identity/)
    f.db.exec("DELETE FROM messages; DELETE FROM sessions; INSERT INTO sessions VALUES ('a','{}'); INSERT INTO messages(id,session_id,role,content,timestamp) VALUES (1,CAST(x'610062' AS TEXT),'user','NUL-foreign-key',1)")
    await assert.rejects(hermesPage(f.source,'s',1), /identity/)
  } finally { f.close() }
})
