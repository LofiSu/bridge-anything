import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { opencodePage } from '../src/archive/opencode.ts';
import { ExportService } from '../src/archive/export.ts';
// First-party pin e673ccdcf519ad396e622a603781fe15d5ebd224:
// sql.ts 8684925220d9edeecdb066ca1b2d82afe4f46359; history.ts 8fa523245d6a753b0f0599ac31a2f8e63c7b3148;
// initial V1 DDL 7daffe20db7463a77e7656ff458f312eeef718e5; v1-migration.bun.ts 748971782e4efb69ff97887222444adccbf07b2a.
function fixture(split = true, v1 = false, databaseName = 'opencode.db') {
    const base = mkdtempSync(join(tmpdir(), 'opencode-test-'));
    const source = join(base, 'source'), work = join(base, 'work');
    mkdirSync(source);
    mkdirSync(work);
    mkdirSync(join(base, 'archive'), { mode: 0o700 });
    const db = new DatabaseSync(join(source, databaseName));
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
 CREATE TABLE session_v2(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT, directory TEXT NOT NULL, version TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
 CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,seq INTEGER,time_created INTEGER,time_updated INTEGER,data TEXT);
 CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT);
 INSERT INTO session_v2 VALUES ('a','p','Alpha','/work','2',1,2),('b','p','Beta','/work','2',1,2);`);
    // Additional session metadata columns from the pinned current sql.ts; payload tables
    // below have every physical history column, not an invented common schema.
    for (const name of ['workspace_id','parent_id','fork_session_id','fork_boundary','path','share_url','summary_diffs','metadata','revert','permission','agent','model','idle_outcome']) db.exec(`ALTER TABLE session_v2 ADD COLUMN ${name} TEXT`)
    for (const name of ['summary_additions','summary_deletions','summary_files','time_busy','time_idle','time_viewed','time_compacting','time_archived','time_suspended']) db.exec(`ALTER TABLE session_v2 ADD COLUMN ${name} INTEGER`)
    for (const name of ['cost','tokens_input','tokens_output','tokens_reasoning','tokens_cache_read','tokens_cache_write','resume_attempts']) db.exec(`ALTER TABLE session_v2 ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`)
    db.exec("ALTER TABLE session_v2 ADD COLUMN slug TEXT NOT NULL DEFAULT 'fixture'")
    const insert = db.prepare('INSERT INTO session_message VALUES (?,?,?,?,?,?,?)');
    insert.run('z', 'a', 'assistant', 1, 1, 2, JSON.stringify({ content: [{ type: 'text', text: 'inline' }], time: { created: 1 } }));
    insert.run('q', 'a', 'user', 0, 2000, 2001, JSON.stringify({ text: 'hello\u0000world' }));
    insert.run('bmsg', 'b', 'compaction', 0, 3000, 3001, JSON.stringify({ summary: 'summary', native: { messages: ['replay'] } }));
    if (split) {
        db.exec('CREATE TABLE session_part(message_id TEXT,session_id TEXT,ordinal INTEGER,type TEXT,call_id TEXT,time_created INTEGER,time_updated INTEGER,data TEXT,PRIMARY KEY(message_id,ordinal))');
        const p = db.prepare('INSERT INTO session_part VALUES (?,?,?,?,?,?,?,?)');
        p.run('z', 'a', 2, 'future', null, 1, 2, JSON.stringify({ type: 'future', synthetic: true, ignored: true, payload: 'unknown' }));
        p.run('z', 'a', 1, 'text', null, 1, 2, JSON.stringify({ type: 'text', text: 'split' }));
    }
    if (v1)
        addV1(db);
    return { base, source, work, db, close() { db.close(); rmSync(base, { recursive: true, force: true }); } };
}
function addV1(db: DatabaseSync) {
    db.exec(`CREATE TABLE session(id TEXT PRIMARY KEY,project_id TEXT,title TEXT,directory TEXT,version TEXT,time_created INTEGER,time_updated INTEGER);
 CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,time_updated INTEGER,data TEXT);
 CREATE TABLE part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,time_created INTEGER,time_updated INTEGER,data TEXT);
 INSERT INTO session VALUES ('a','p','stale','/work','1',1,2),('c','p','V1','/work','1',1,2);
 INSERT INTO message VALUES ('old','a',1,2,'{"role":"user"}'),('m2','c',20,21,'{"role":"assistant"}'),('m1','c',10,11,'{"role":"user"}');
 INSERT INTO part VALUES ('p2','m2','c',1,2,'{"type":"reasoning","text":"think"}'),('p1','m1','c',10,11,'{"type":"text","text":"legacy","ignored":true}');`);
}
function eventFixture() {
    const base = mkdtempSync(join(tmpdir(), 'opencode-event-test-'));
    const source = join(base, 'source'), work = join(base, 'work');
    mkdirSync(source);
    mkdirSync(work);
    const db = new DatabaseSync(join(source, 'opencode.db'));
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
 CREATE TABLE session(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,workspace_id TEXT,parent_id TEXT,slug TEXT NOT NULL,directory TEXT NOT NULL,path TEXT,title TEXT NOT NULL,version TEXT NOT NULL,share_url TEXT,summary_additions INTEGER,summary_deletions INTEGER,summary_files INTEGER,summary_diffs TEXT,metadata TEXT,cost REAL NOT NULL,tokens_input INTEGER NOT NULL,tokens_output INTEGER NOT NULL,tokens_reasoning INTEGER NOT NULL,tokens_cache_read INTEGER NOT NULL,tokens_cache_write INTEGER NOT NULL,revert TEXT,permission TEXT,agent TEXT,model TEXT,time_created INTEGER NOT NULL,time_updated INTEGER NOT NULL,time_compacting INTEGER,time_archived INTEGER);
 CREATE TABLE event(id TEXT PRIMARY KEY,aggregate_id TEXT NOT NULL,seq INTEGER NOT NULL,type TEXT NOT NULL,data TEXT NOT NULL);
 CREATE TABLE event_sequence(aggregate_id TEXT PRIMARY KEY,seq INTEGER NOT NULL,owner_id TEXT);
 CREATE TABLE account(id TEXT PRIMARY KEY,access_token TEXT);
 CREATE TABLE credential(id TEXT PRIMARY KEY,value TEXT);
 INSERT INTO session (id,project_id,slug,directory,title,version,cost,tokens_input,tokens_output,tokens_reasoning,tokens_cache_read,tokens_cache_write,time_created,time_updated) VALUES ('s1','project','slug','/workspace','Event session','1.19.0',0,0,0,0,0,0,1,2);
 INSERT INTO event_sequence VALUES ('s1',4,'owner');`);
    const event = db.prepare('INSERT INTO event VALUES (?,?,?,?,?)');
    event.run('e1', 's1', 1, 'session.created.1', JSON.stringify({ sessionID: 's1', info: { id: 's1', title: 'Event session', time: { created: 1, updated: 2 }, api_key: 'must-not-export' } }));
    event.run('e2', 's1', 2, 'message.updated.1', JSON.stringify({ sessionID: 's1', info: { id: 'm1', sessionID: 's1', role: 'user', time: { created: 3 }, api_key: 'must-not-export' } }));
    event.run('e3', 's1', 3, 'message.part.updated.1', JSON.stringify({ sessionID: 's1', part: { id: 'p1', messageID: 'm1', sessionID: 's1', type: 'text', text: 'hello event' } }));
    event.run('e4', 's1', 4, 'message.updated.1', JSON.stringify({ sessionID: 's1', info: { id: 'm2', sessionID: 's1', role: 'assistant', time: { created: 4 } } }));
    event.run('e5', 's1', 5, 'message.part.updated.1', JSON.stringify({ sessionID: 's1', part: { id: 'p2', messageID: 'm2', sessionID: 's1', type: 'text', text: 'reply event' } }));
    return { base, source, work, db, close() { db.close(); rmSync(base, { recursive: true, force: true }); } };
}
test('OpenCode event-log schema replays bounded messages and excludes credential tables', async () => {
    const f = eventFixture();
    try {
        const p = await opencodePage(f.source, 'key', 1, undefined, { temporaryRoot: f.work });
        assert.equal(p.total, 1);
        assert.deepEqual(p.conversations[0]?.messages.map(message => [message.role, message.content]), [['user', 'hello event'], ['assistant', 'reply event']]);
        const raw = JSON.stringify(p.conversations[0]?.raw);
        assert.match(raw, /event-log-v1/);
        assert.match(raw, /credential/);
        assert.doesNotMatch(raw, /must-not-export|access_token/);
        assert.deepEqual((p.conversations[0]?.raw as { omittedTables: string[] }).omittedTables, ['account', 'account_state', 'control_account', 'credential', 'session_share']);
    }
    finally {
        f.close();
    }
});
test('OpenCode event tables do not displace a recognized legacy layout', async () => {
    const f = fixture(false, true);
    try {
        f.db.exec('CREATE TABLE event(id TEXT PRIMARY KEY, aggregate_id TEXT, seq INTEGER, type TEXT, data TEXT)');
        f.db.exec("INSERT INTO event VALUES ('unrelated','a',1,'legacy.note.1','{}')");
        const page = await opencodePage(f.source, 'key', 5, undefined, { temporaryRoot: f.work });
        assert.equal(page.total, 3);
        assert.deepEqual(page.conversations.map(conversation => conversation.title), ['Alpha', 'Beta', 'V1']);
    }
    finally {
        f.close();
    }
});
test('OpenCode event-log rejects an unknown event without publishing a complete conversation', async () => {
    const f = eventFixture();
    try {
        f.db.prepare('INSERT INTO event VALUES (?,?,?,?,?)').run('e-unknown', 's1', 6, 'session.future.1', JSON.stringify({ sessionID: 's1', future: true }));
        const page = await opencodePage(f.source, 'key', 1, undefined, { temporaryRoot: f.work });
        assert.equal(page.conversations.length, 0);
        assert.deepEqual(page.errors, [{ file: 's1', code: 'invalid_source' }]);
    }
    finally {
        f.close();
    }
});
test('OpenCode event-log reports duplicate sequences and oversized event payloads', async () => {
    const duplicate = eventFixture();
    try {
        duplicate.db.prepare('INSERT INTO event VALUES (?,?,?,?,?)').run('e-duplicate', 's1', 5, 'message.updated.1', JSON.stringify({ sessionID: 's1', info: { id: 'm3', sessionID: 's1', role: 'user' } }));
        const page = await opencodePage(duplicate.source, 'key', 1, undefined, { temporaryRoot: duplicate.work });
        assert.deepEqual(page.errors, [{ file: 's1', code: 'invalid_source' }]);
    }
    finally {
        duplicate.close();
    }
    const oversized = eventFixture();
    try {
        const page = await opencodePage(oversized.source, 'key', 1, undefined, { temporaryRoot: oversized.work, maxConversationBytes: 128 });
        assert.deepEqual(page.errors, [{ file: 's1', code: 'source_limit_exceeded' }]);
    }
    finally {
        oversized.close();
    }
});
test('OpenCode split V2 reads WAL, seq and split+inline, preserves unknown parts and provenance', async () => {
    const f = fixture();
    try {
        const p = await opencodePage(f.source, 'key', 1, undefined, { temporaryRoot: f.work });
        assert.equal(p.total, 2);
        assert.ok(p.nextCursor);
        const c = p.conversations[0];
        assert.deepEqual(c.messages.map(m => m.id), ['q', 'z']);
        assert.equal(c.messages[0].content, 'hello\0world');
        assert.equal(c.messages[1].content, 'split\ninline');
        assert.match(JSON.stringify(c.raw), /split-v2/);
        assert.match(JSON.stringify(c.raw), /physical-all/);
        assert.match(JSON.stringify(c.raw), /unknown/);
        assert.match(JSON.stringify(c.raw), /derived:/);
        assert.equal(c.messages[0].timestamp, '1970-01-01T00:00:02.000Z');
        assert.deepEqual(readdirSync(f.work), []);
        await assert.rejects(opencodePage(f.source, 'other', 1, p.nextCursor!, { temporaryRoot: f.work }), /stale/);
        f.db.exec("UPDATE session_v2 SET title='changed' WHERE id='a'");
        await assert.rejects(opencodePage(f.source, 'key', 1, p.nextCursor!, { temporaryRoot: f.work }), /stale/);
    }
    finally {
        f.close();
    }
});
test('OpenCode embedded V2 and in-progress/completed migration use V2 precedence', async () => {
    const f = fixture(false, true);
    try {
        f.db.exec(`INSERT INTO kv VALUES ('migration.v1-v2','{"phase":"sessions","cursor":"a"}')`);
        let p = await opencodePage(f.source, 'key', 5, undefined, { temporaryRoot: f.work });
        assert.equal(p.total, 3);
        assert.deepEqual(p.conversations.map(c => c.id), ['a', 'b', 'c']);
        assert.equal(p.conversations[0].title, 'Alpha');
        assert.deepEqual(p.conversations[2].messages.map(m => m.id), ['m1', 'm2']);
        assert.equal(p.conversations[2].messages[1].content, 'think');
        f.db.exec(`UPDATE kv SET value='{"phase":"completed"}' WHERE key='migration.v1-v2'`);
        p = await opencodePage(f.source, 'key');
        assert.equal(p.total, 2);
    }
    finally {
        f.close();
    }
});
test('OpenCode V1 SQLite uses column IDs and part native ID order', async () => {
    const f = fixture(false, true);
    try {
        f.db.exec('DROP TABLE session_message; DROP TABLE session_v2');
        const p = await opencodePage(f.source, 'k');
        assert.equal(p.total, 2);
        assert.equal(p.conversations[1].messages[0].id, 'm1');
        assert.equal(p.conversations[1].messages[0].content, 'legacy');
    }
    finally {
        f.close();
    }
});
test('OpenCode limits, malformed sessions, cancellation, schema refusal and cleanup', async () => {
    const f = fixture();
    try {
        assert.equal((await opencodePage(f.source, 'k', 1, undefined, { maxMessages: 1 })).errors[0].code, 'source_limit_exceeded');
        assert.equal((await opencodePage(f.source, 'k', 1, undefined, { maxConversationBytes: 1 })).errors[0].code, 'source_limit_exceeded');
        await assert.rejects(opencodePage(f.source, 'k', 1, undefined, { maxSessions: 1 }), /limit/);
        await assert.rejects(opencodePage(f.source, 'k', 1, undefined, { signal: AbortSignal.abort() }), /cancel/);
        const controller = new AbortController();
        await assert.rejects(opencodePage(f.source, 'k', 1, undefined, { signal: controller.signal, onProgress: () => controller.abort(), temporaryRoot: f.work }), /cancel/);
        f.db.exec("UPDATE session_message SET data='broken' WHERE id='q'");
        const p = await opencodePage(f.source, 'k');
        assert.equal(p.errors.length, 1);
        assert.equal(p.conversations[0].id, 'b');
        f.db.exec('DROP TABLE session_message');
        await assert.rejects(opencodePage(f.source, 'k', 1, undefined, { temporaryRoot: f.work }), /schema/);
        assert.deepEqual(readdirSync(f.work), []);
    }
    finally {
        f.close();
    }
});
test('OpenCode service authorizes before I/O, repeat dedup and offline read/search', async () => {
    const f = fixture();
    try {
        const s = new ExportService(join(f.base, 'archive'), { owner: ['p'] }, { o: { project: 'p', kind: 'opencode', root: f.source } });
        await assert.rejects(s.exportPage('other', 'p', 'o'), /forbidden/);
        assert.throws(() => s.run('owner', 'p', 'o'), /asynchronous/);
        const p = await s.exportPage('owner', 'p', 'o');
        assert.equal(p.exported.length, 2);
        assert.deepEqual(p.errors, []);
        await s.exportPage('owner', 'p', 'o');
        assert.equal(s.list('owner', 'p', 'o').conversations.length, 2);
        assert.equal(s.read('owner', 'p', 'o', p.exported[0].id).messageCount, 2);
        assert.equal(s.search('owner', 'p', 'o', 'inline').matches.length, 1);
    }
    finally {
        f.close();
    }
});
// Historical first-party serializer: dac73572e0ecf708d2968bb981e3fe65743dfbda.
// storage/storage.ts 18f2d67e7ac0334b3d3f140a5b5f367fa70b231f;
// session/index.ts b81a21a57bee0c8f6d48ee6b73a9866aa6bb0810.
// session/message-v2.ts 08e6cf0bc763619672c457c1ea40cf7213406f8a (native key ordering).
function legacy(root: string) {
    const put = (path: string, data: object) => { const pieces = path.split('/'); mkdirSync(join(root, 'storage', ...pieces.slice(0, -1)), { recursive: true }); writeFileSync(join(root, 'storage', path), JSON.stringify(data)); };
    put('session/project/s.json', { id: 's', title: 'Legacy', time: { created: 1 } });
    put('message/s/m.json', { id: 'm', sessionID: 's', role: 'assistant', time: { created: 1234 } });
    put('part/m/p2.json', { id: 'p2', sessionID: 's', messageID: 'm', type: 'tool', tool: 'shell', state: { status: 'completed', input: { command: 'pwd' }, output: 'result' } });
    put('part/m/p1.json', { id: 'p1', sessionID: 's', messageID: 'm', type: 'text', text: 'legacy text', synthetic: true, ignored: true });
}
test('OpenCode actual legacy directory structure exports messages and parts only when database absent', async () => {
    const f = fixture();
    try {
        f.db.close();
        rmSync(join(f.source, 'opencode.db'));
        legacy(f.source);
        const p = await opencodePage(f.source, 'k');
        assert.equal(p.total, 1);
        assert.equal(p.conversations[0].id, 's');
        assert.equal(p.conversations[0].messages[0].timestamp, '1970-01-01T00:00:01.234Z');
        assert.match(p.conversations[0].messages[0].content, /legacy text.*\n.*result/s);
        assert.match(JSON.stringify(p), /ignored/);
        writeFileSync(join(f.source, 'opencode.db'), 'bad SQLite');
        await assert.rejects(opencodePage(f.source, 'k'), /header/);
        rmSync(join(f.source, 'opencode.db'));
        symlinkSync('/does-not-exist', join(f.source, 'opencode.db'));
        await assert.rejects(opencodePage(f.source, 'k'), /unsafe/);
    }
    finally {
        rmSync(f.base, { recursive: true, force: true });
    }
});
test('OpenCode preserves Unicode/BOM identities and NUL/TEXT and BLOB raw bytes; rejects invalid byte identity', async () => {
    const f = fixture();
    try {
        const id = '\ufeff日本';
        f.db.prepare('INSERT INTO session_v2(id,project_id,title,directory,version,time_created,time_updated) VALUES (?,?,?,?,?,?,?)').run(id, 'p', 'Unicode', '/w', '2', 1, 2);
        f.db.prepare('INSERT INTO session_message VALUES (?,?,?,?,?,?,?)').run('unicode', id, 'user', 0, 1, 2, Buffer.from('{"text":"binary raw"}'));
        let p = await opencodePage(f.source, 'k');
        assert.deepEqual(p.errors, []);
        assert.equal(p.conversations[2].id, id);
        assert.equal(p.conversations[2].messages[0].content, 'binary raw');
        assert.match(JSON.stringify(p.conversations[2].raw), /base64/);
        f.db.exec("UPDATE session_v2 SET id=CAST(x'ff' AS TEXT) WHERE id='a'; UPDATE session_message SET session_id=CAST(x'ff' AS TEXT) WHERE session_id='a'; UPDATE session_part SET session_id=CAST(x'ff' AS TEXT) WHERE session_id='a'");
        p = await opencodePage(f.source, 'k');
        assert.equal(p.errors.length, 1);
        assert.equal(p.conversations.length, 2);
        f.db.exec("UPDATE session_message SET session_id=CAST(x'00' AS TEXT) WHERE id='unicode'");
        await assert.rejects(opencodePage(f.source, 'k'), /parent/);
    }
    finally {
        f.close();
    }
});
test('OpenCode SQL byte preflight rejects giant payload and identities before JS materialization', async () => {
    const f = fixture();
    try {
        f.db.exec("UPDATE session_message SET data=zeroblob(5000000) WHERE id='q'");
        assert.equal((await opencodePage(f.source, 'k')).errors[0].code, 'source_limit_exceeded');
        f.db.exec("UPDATE session_v2 SET id=CAST(zeroblob(5000000) AS TEXT) WHERE id='a'");
        await assert.rejects(opencodePage(f.source, 'k'), /identity/);
    }
    finally {
        f.close();
    }
});
test('OpenCode operator CLI database name accepts a component and rejects caller paths and unsafe names', async () => {
    const f = fixture(true, false, 'opencode-preview.db');
    try {
        legacy(f.source); // A valid explicit custom DB must win over a legacy profile too.
        const config = join(f.base, 'bridge.json'), cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
        const call = async (tool: string, args: object) => JSON.parse((await promisify(execFile)(process.execPath, [cli, 'call', config, 'owner', tool, JSON.stringify(args)], { timeout: 10000 })).stdout);
        const configValue = { database: 'bridge.sqlite', grants: { owner: ['p'] }, archive: { root: 'archive', sources: { o: { project: 'p', kind: 'opencode', root: 'source', databaseName: 'opencode-preview.db' } } } };
        writeFileSync(config, JSON.stringify(configValue));
        assert.equal((await call('export_sources', { project: 'p' })).sources[0].kind, 'opencode');
        assert.equal((await call('export_run', { project: 'p', source: 'o' })).exported.length, 2);
        await assert.rejects(call('export_run', { project: 'p', source: f.source }), /forbidden/);
        configValue.archive.sources.o.databaseName = '../opencode.db';
        writeFileSync(config, JSON.stringify(configValue));
        await assert.rejects(call('export_sources', { project: 'p' }));
    }
    finally {
        f.close();
    }
});
test('OpenCode keeps invalid UTF8 TEXT raw bytes, binary payload types and embedded NUL metadata', async () => {
    const f = fixture();
    try {
        f.db.prepare('UPDATE session_v2 SET title=? WHERE id=?').run('title\0tail', 'a');
        f.db.exec("UPDATE session_message SET data=CAST(x'7b2274657874223a22ff227d' AS TEXT) WHERE id='q'");
        const p = await opencodePage(f.source, 'k');
        assert.equal(p.errors.length, 0);
        assert.equal(p.conversations[0].title, 'title\0tail');
        assert.equal(p.conversations[0].messages[0].content, '\ufffd');
        assert.match(JSON.stringify(p.conversations[0].messages[0].raw), /eyJ0ZXh0Ijoi\/yJ9/);
        assert.match(JSON.stringify(p.conversations[0].messages[0].raw), /storageType.*text/);
    }
    finally {
        f.close();
    }
});
test('OpenCode legacy bounds, partial errors, cursor binding and link rejection', async () => {
    const base = mkdtempSync(join(tmpdir(), 'opencode-legacy-'));
    try {
        legacy(base);
        let p = await opencodePage(base, 'k', 1, undefined, { maxConversationBytes: 1 });
        assert.equal(p.errors[0].code, 'source_limit_exceeded');
        mkdirSync(join(base, 'storage', 'session', 'other'));
        writeFileSync(join(base, 'storage', 'session', 'other', 't.json'), JSON.stringify({ id: 't', title: 'second' }));
        p = await opencodePage(base, 'k', 1);
        assert.equal(p.total, 2);
        assert.ok(p.nextCursor);
        await assert.rejects(opencodePage(base, 'different', 1, p.nextCursor!), /stale/);
        writeFileSync(join(base, 'storage', 'part', 'm', 'p1.json'), 'bad');
        p = await opencodePage(base, 'k');
        assert.equal(p.conversations.length, 1);
        assert.equal(p.errors.length, 1);
        symlinkSync('/outside', join(base, 'storage', 'part', 'unsafe'));
        await assert.rejects(opencodePage(base, 'k'), /unsafe/);
    }
    finally {
        rmSync(base, { recursive: true, force: true });
    }
});
test('OpenCode legacy native key order differs from V1 SQLite timestamp order', async () => {
 const base=mkdtempSync(join(tmpdir(),'opencode-legacy-order-'))
 try {
  legacy(base)
  writeFileSync(join(base,'storage','message','s','a.json'),JSON.stringify({id:'a',sessionID:'s',role:'user',time:{created:9000}}))
  const page=await opencodePage(base,'k')
  assert.deepEqual(page.conversations[0].messages.map(message=>message.id),['a','m'])
 } finally {rmSync(base,{recursive:true,force:true})}
})

test('OpenCode migration refresh preserves native middle insertion and marks missing rows as retained history', async () => {
    const f = fixture(false, true);
    const service = () => new ExportService(join(f.base, 'archive'), { owner: ['p'] }, { o: { project: 'p', kind: 'opencode', root: f.source } });
    try {
        const initial = await service().exportPage('owner', 'p', 'o');
        assert.deepEqual(initial.errors, []);
        assert.deepEqual(service().read('owner', 'p', 'o', 'c').messages.map(message => message.id), ['m1', 'm2']);
        // First-party transformSession inserts synthetic messages between retained IDs,
        // then assigns new seq values (748971782e4efb69ff97887222444adccbf07b2a).
        f.db.exec(`INSERT INTO session_v2(id,project_id,title,directory,version,time_created,time_updated) VALUES ('c','p','migrated','/w','2',1,2);
          INSERT INTO session_message VALUES
          ('m1','c','user',0,10,11,'{"text":"legacy"}'),
          ('synthetic','c','synthetic',1,10,11,'{"text":"native migration synthetic"}'),
          ('m2','c','assistant',2,20,21,'{"content":[]}');`);
        const native = await opencodePage(f.source, 'key');
        assert.deepEqual(native.conversations[2].messages.map(message => message.id), ['m1', 'synthetic', 'm2']);
        const refreshed = await service().exportPage('owner', 'p', 'o');
        assert.deepEqual(refreshed.errors, []);
        let offline = service().read('owner', 'p', 'o', 'c');
        assert.deepEqual(offline.messages.map(message => message.id), ['m1', 'synthetic', 'm2']);
        assert.equal(offline.sourceMessageCount, 3);
        assert.equal(offline.retainedMessageCount, 0);
        assert.deepEqual(offline.messages.map(message => message.inLatestSource), [true, true, true]);
        // A later source view may omit a physical record. Keep its archive history,
        // explicitly outside the latest native source membership and chronology.
        f.db.exec("DELETE FROM session_message WHERE id='synthetic'");
        assert.deepEqual((await service().exportPage('owner', 'p', 'o')).errors, []);
        f.db.close();
        rmSync(f.source, { recursive: true });
        offline = service().read('owner', 'p', 'o', 'c');
        assert.deepEqual(offline.messages.map(message => message.id), ['m1', 'm2', 'synthetic']);
        assert.equal(offline.sourceMessageCount, 2);
        assert.equal(offline.retainedMessageCount, 1);
        assert.deepEqual(offline.messages.map(message => message.inLatestSource), [true, true, false]);
        const summary = service().list('owner', 'p', 'o').conversations.find(conversation => conversation.id === 'c');
        assert.equal(summary?.sourceMessageCount, 2);
        assert.equal(summary?.retainedMessageCount, 1);
        assert.equal(service().search('owner', 'p', 'o', 'native migration synthetic').matches[0].inLatestSource, false);
    } finally {
        try { f.db.close(); } catch { /* Already closed to prove offline queries. */ }
        rmSync(f.base, { recursive: true, force: true });
    }
});

test('OpenCode explicit database selection never falls back across profiles in page, service or CLI', async () => {
    const base = mkdtempSync(join(tmpdir(), 'opencode-exclusive-db-'));
    const source = join(base, 'source'), archive = join(base, 'archive');
    mkdirSync(source);
    mkdirSync(archive, { mode: 0o700 });
    legacy(source);
    const unavailable = (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /selected OpenCode database unavailable/);
        assert.ok(!error.message.includes(source));
        return true;
    };
    try {
        await assert.rejects(opencodePage(source, 'preview', 5, undefined, { databaseName: 'opencode-preview.db' }), unavailable);
        // Explicitly naming the default is also an exclusive selection.
        await assert.rejects(opencodePage(source, 'explicit-default', 5, undefined, { databaseName: 'opencode.db' }), unavailable);
        assert.equal((await opencodePage(source, 'automatic')).conversations[0].id, 's');
        const service = new ExportService(archive, { owner: ['p'] }, {
            selected: { project: 'p', kind: 'opencode', root: source, databaseName: 'opencode-preview.db' },
            automatic: { project: 'p', kind: 'opencode', root: source },
        });
        await assert.rejects(service.exportPage('owner', 'p', 'selected'), unavailable);
        assert.equal(service.list('owner', 'p', 'selected').conversations.length, 0);
        assert.equal((await service.exportPage('owner', 'p', 'automatic')).exported[0].id, 's');
        const config = join(base, 'bridge.json'), cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
        const sources: Record<string, { project: string; kind: string; root: string; databaseName?: string }> = {
            selected: { project: 'p', kind: 'opencode', root: 'source', databaseName: 'opencode-preview.db' },
            automatic: { project: 'p', kind: 'opencode', root: 'source' },
        };
        writeFileSync(config, JSON.stringify({ database: 'bridge.sqlite', grants: { owner: ['p'] }, archive: { root: 'archive', sources } }));
        const call = async (id: string) => JSON.parse((await promisify(execFile)(process.execPath, [cli, 'call', config, 'owner', 'export_run', JSON.stringify({ project: 'p', source: id })], { timeout: 10000 })).stdout);
        await assert.rejects(call('selected'), error => {
            assert.ok(error instanceof Error);
            assert.match(error.message, /selected OpenCode database unavailable/);
            assert.ok(!error.message.includes(source));
            return true;
        });
        assert.equal((await call('automatic')).exported[0].id, 's');
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

for (const layout of ['sqlite-text', 'sqlite-blob', 'legacy'] as const) {
    test(`OpenCode ${layout} redacts structured credential fields before raw and tool text serialization`, async () => {
        const f = fixture(false, true);
        const marker = 'fixture-structured-credential-marker';
        const ordinary = 'literal authorization=Bearer transcript-example';
        const tool = { type: 'tool', tool: 'shell', agent: 'agent-safe', model: { id: 'model-safe', providerID: 'provider-safe' }, state: { status: 'completed', input: { command: 'pwd' }, output: ordinary, metadata: { authorization: `Bearer ${marker}`, nested: [{ apiKey: marker }], input_tokens: 42 }, time: { start: 1, end: 2 } } };
        try {
            if (layout === 'legacy') {
                f.db.close();
                rmSync(join(f.source, 'opencode.db'));
                legacy(f.source);
                writeFileSync(join(f.source, 'storage', 'part', 'm', 'p2.json'), JSON.stringify({ ...tool, id: 'p2', messageID: 'm', sessionID: 's' }));
            } else {
                const value = JSON.stringify(tool);
                f.db.prepare('UPDATE part SET data=? WHERE id=?').run(layout === 'sqlite-blob' ? Buffer.from(value) : value, 'p2');
                // Cover embedded message JSON and session JSON metadata too, not only parts.
                f.db.prepare('UPDATE session_message SET data=? WHERE id=?').run(JSON.stringify({ content: [tool], metadata: { authorization: marker } }), 'z');
                f.db.prepare('UPDATE session_v2 SET metadata=? WHERE id=?').run(JSON.stringify({ authorization: marker, agent: 'agent-safe' }), 'a');
                f.db.prepare('UPDATE session_v2 SET model=?, agent=?, tokens_input=? WHERE id=?').run(JSON.stringify({ id: 'model-safe', providerID: 'provider-safe', variant: 'default' }), 'agent-safe', 42, 'a');
            }
            const native = await opencodePage(f.source, 'redaction-fixture');
            assert.deepEqual(native.errors, []);
            const nativeRaw = JSON.stringify(native);
            assert.ok(!nativeRaw.includes(marker));
            assert.ok(!nativeRaw.includes(Buffer.from(JSON.stringify(tool)).toString('base64')));
            assert.match(nativeRaw, /"originalBytesRetained":false/);
            assert.match(nativeRaw, /archive credential fields/);
            const service = new ExportService(join(f.base, 'archive'), { owner: ['p'] }, { o: { project: 'p', kind: 'opencode', root: f.source } });
            const page = await service.exportPage('owner', 'p', 'o');
            assert.deepEqual(page.errors, []);
            const id = layout === 'legacy' ? 's' : 'c';
            const read = service.read('owner', 'p', 'o', id);
            assert.ok(!JSON.stringify(read).includes(marker));
            assert.match(JSON.stringify(read), /REDACTED/);
            assert.ok(JSON.stringify(read).includes(ordinary));
            assert.equal(service.search('owner', 'p', 'o', marker).matches.length, 0);
            assert.ok(service.search('owner', 'p', 'o', 'transcript-example').matches.length > 0);
            const files = readdirSync(join(f.base, 'archive'), { recursive: true }).map(String).filter(name => /\.(json|jsonl|md)$/.test(name));
            assert.ok(files.some(name => name.endsWith('archive.json')));
            assert.ok(files.some(name => name.endsWith('.jsonl')));
            assert.ok(files.some(name => name.endsWith('.md')));
            const serialized = files.map(name => readFileSync(join(f.base, 'archive', name), 'utf8')).join('\n');
            assert.ok(!serialized.includes(marker));
            assert.ok(!serialized.includes(Buffer.from(JSON.stringify(tool)).toString('base64')));
            assert.ok(serialized.includes(ordinary));
            assert.match(serialized, /agent-safe/);
            assert.match(serialized, /model-safe/);
            assert.match(serialized, /input_tokens/);
            assert.match(serialized, /42/);
        } finally {
            try { f.db.close(); } catch { /* Legacy fixture closes SQLite before fallback. */ }
            rmSync(f.base, { recursive: true, force: true });
        }
    });
}
