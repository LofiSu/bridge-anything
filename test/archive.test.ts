import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ArchiveStore } from '../src/archive/store.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'bridge-archive-'))
  chmodSync(root, 0o700)
  const grants = { owner: ['demo'], stranger: ['other'] }
  return { root, store: new ArchiveStore(root, grants), close: () => rmSync(root, { recursive: true, force: true }) }
}
const conversation = (id: string, content = 'hello') => ({
  id, title: `Chat ${id}`, messages: [{ id: 'm1', role: 'user', content, timestamp: null }],
})

test('archive survives restart, deduplicates source message IDs and preserves raw metadata', () => {
  const f = fixture()
  try {
    f.store.save('owner', 'demo', 'codex', { ...conversation('chat'), raw: { model: 'example', apiKey: 'secret' } })
    f.store.save('owner', 'demo', 'codex', { ...conversation('chat', 'edited'), messages: [
      conversation('chat', 'edited').messages[0], { id: 'm2', role: 'assistant', content: 'reply', timestamp: '2026-12-01T00:00:00Z' },
    ] })
    const reopened = new ArchiveStore(f.root, { owner: ['demo'] })
    const saved = reopened.read('owner', 'demo', 'codex', 'chat')
    assert.deepEqual(saved.messages.map(m => m.content), ['edited', 'reply'])
    assert.equal(saved.messages[0].timestamp, null)
    assert.deepEqual(saved.raw, { model: 'example', apiKey: '[REDACTED]' })
    const source = readdirSync(join(f.root, readdirSync(f.root)[0]))[0]
    const files = readdirSync(join(f.root, readdirSync(f.root)[0], source))
    assert.ok(files.includes('archive.json'))
    assert.ok(files.includes('index.md'))
    assert.ok(files.includes('AGENTS.md'))
    assert.match(readFileSync(join(f.root, readdirSync(f.root)[0], source, 'index.md'), 'utf8'), /Chat chat/)
  } finally { f.close() }
})

test('archive lists and searches offline with cursors bound to source, query and project', () => {
  const f = fixture()
  try {
    for (const id of ['b', 'a', 'c']) f.store.save('owner', 'demo', 'claude', conversation(id))
    const page = f.store.list('owner', 'demo', 'claude', 2)
    assert.deepEqual(page.conversations.map(c => c.id), ['a', 'b'])
    assert.ok(page.nextCursor)
    assert.deepEqual(f.store.list('owner', 'demo', 'claude', 2, page.nextCursor!).conversations.map(c => c.id), ['c'])
    assert.throws(() => f.store.list('owner', 'demo', 'codex', 2, page.nextCursor!), /cursor/)
    const found = f.store.search('owner', 'demo', 'claude', 'hello', 2)
    assert.equal(found.matches.length, 2)
    assert.equal(f.store.search('owner', 'demo', 'claude', 'hello', 2, found.nextCursor!).matches.length, 1)
    assert.throws(() => f.store.search('owner', 'demo', 'claude', 'other', 2, found.nextCursor!), /cursor/)
    assert.throws(() => f.store.list('owner', 'demo', 'claude', 0), /limit/)
  } finally { f.close() }
})

test('archive checks current authorization for every read, write and search', () => {
  const f = fixture()
  try {
    f.store.save('owner', 'demo', 'codex', conversation('private'))
    assert.throws(() => f.store.read('stranger', 'demo', 'codex', 'private'), /forbidden/)
    assert.throws(() => f.store.save('stranger', 'demo', 'codex', conversation('private')), /forbidden/)
    assert.throws(() => f.store.list('stranger', 'demo', 'codex', 10), /forbidden/)
    assert.throws(() => f.store.search('stranger', 'demo', 'codex', 'hello', 10), /forbidden/)
    const revoked = new ArchiveStore(f.root, { owner: [] })
    assert.throws(() => revoked.read('owner', 'demo', 'codex', 'private'), /forbidden/)
  } finally { f.close() }
})

test('source identifiers cannot escape root and symlinked archive files are rejected', () => {
  const f = fixture()
  const outside = mkdtempSync(join(tmpdir(), 'bridge-outside-'))
  try {
    f.store.save('owner', 'demo', '../../outside', conversation('../chat'))
    const project = join(f.root, readdirSync(f.root)[0])
    const source = join(project, readdirSync(project)[0])
    assert.equal(statSync(source).mode & 0o777, 0o700)
    assert.equal(statSync(join(source, 'archive.json')).mode & 0o777, 0o600)
    rmSync(join(source, 'archive.json'))
    symlinkSync(join(outside, 'stolen.json'), join(source, 'archive.json'))
    assert.throws(() => f.store.save('owner', 'demo', '../../outside', conversation('x')), /unsafe/)
    assert.deepEqual(readdirSync(outside), [])
  } finally { f.close(); rmSync(outside, { recursive: true, force: true }) }
})

test('insecure root and duplicate message IDs in a snapshot fail explicitly', () => {
  const f = fixture()
  try {
    const item = conversation('x')
    assert.throws(() => f.store.save('owner', 'demo', 'codex', { ...item, messages: [...item.messages, ...item.messages] }), /duplicate/)
    chmodSync(f.root, 0o755)
    assert.throws(() => new ArchiveStore(f.root, { owner: ['demo'] }), /private/)
  } finally { f.close() }
})

test('a saved archive revision invalidates outstanding page cursors rather than skipping records', () => {
  const f = fixture()
  try {
    for (const id of ['b', 'c']) f.store.save('owner', 'demo', 'codex', conversation(id))
    const page = f.store.list('owner', 'demo', 'codex', 1)
    f.store.save('owner', 'demo', 'codex', conversation('a'))
    assert.throws(() => f.store.list('owner', 'demo', 'codex', 1, page.nextCursor!), /cursor/)
  } finally { f.close() }
})

test('an oversized merged conversation cannot replace the last readable snapshot', () => {
  const f = fixture()
  const messages = (start: number, count: number) => Array.from({ length: count }, (_, index) => ({
    id: String(start + index), role: 'user', content: 'x', timestamp: null,
  }))
  try {
    f.store.save('owner', 'demo', 'codex', { id: 'large', title: 'large', messages: messages(0, 60_000) })
    assert.throws(() => f.store.save('owner', 'demo', 'codex', {
      id: 'large', title: 'large', messages: messages(60_000, 50_000),
    }))
    assert.equal(f.store.read('owner', 'demo', 'codex', 'large').messages.length, 60_000)
  } finally { f.close() }
})

test('raw credential filtering preserves token usage metadata', () => {
  const f = fixture()
  try {
    f.store.save('owner', 'demo', 'codex', { ...conversation('usage'), raw: {
      tokenCount: 42, max_tokens: 100, access_token: 'secret', nested: { Authorization: 'Bearer secret' },
    } })
    assert.deepEqual(f.store.read('owner', 'demo', 'codex', 'usage').raw, {
      tokenCount: 42, max_tokens: 100, access_token: '[REDACTED]', nested: { Authorization: '[REDACTED]' },
    })
  } finally { f.close() }
})

test('save emits portable Markdown, normalized JSONL and original record views', () => {
  const f = fixture()
  try {
    f.store.save('owner', 'demo', 'codex', { ...conversation('../../chat', 'portable text'), raw: { records: [{ type: 'source_event', api_key: 'hidden' }] } })
    const project = join(f.root, readdirSync(f.root)[0])
    const source = join(project, readdirSync(project)[0])
    const markdown = readdirSync(source).find(name => /^[a-f0-9]{64}\.md$/.test(name))
    assert.ok(markdown)
    const stem = markdown.slice(0, -3)
    assert.match(readFileSync(join(source, markdown), 'utf8'), /portable text/)
    assert.equal(JSON.parse(readFileSync(join(source, `${stem}.jsonl`), 'utf8').trim()).content, 'portable text')
    assert.deepEqual(JSON.parse(readFileSync(join(source, `${stem}.json`), 'utf8')).records, [{ type: 'source_event', api_key: '[REDACTED]' }])
    assert.equal(statSync(join(source, markdown)).mode & 0o777, 0o600)
  } finally { f.close() }
})

test('archive filters normalized credential aliases without destroying safe token counters', () => {
  const f=fixture()
  try {
    const aliases=['api_token','oauth_token','private_key','agent_key'].flatMap(key=>[key,key.replace(/_([a-z])/g,(_,c:string)=>c.toUpperCase()),key.replaceAll('_','-'),` ${key.replaceAll('_','.')} `])
    const saved=f.store.save('owner','demo','s',{...conversation('aliases'),raw:{...Object.fromEntries(aliases.map(key=>[key,'SHARED_CANARY'])),token_count:123,token_limit:456,token_usage:{input:7},tokens:{input:1,output:2,total:3},max_tokens:99}})
    assert.doesNotMatch(JSON.stringify(saved),/SHARED_CANARY/)
    assert.deepEqual((saved.raw as Record<string,unknown>).token_usage,{input:7})
    assert.deepEqual((saved.raw as Record<string,unknown>).tokens,{input:1,output:2,total:3})
    assert.equal((saved.raw as Record<string,unknown>).max_tokens,99)
    assert.equal((saved.raw as Record<string,unknown>).token_count,123)
    const project=join(f.root,readdirSync(f.root)[0]); const source=join(project,readdirSync(project)[0])
    for(const name of readdirSync(source))assert.doesNotMatch(readFileSync(join(source,name),'utf8'),/SHARED_CANARY/)
  } finally {f.close()}
})
