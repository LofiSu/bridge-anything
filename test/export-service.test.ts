import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ExportService } from '../src/archive/export.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'bridge-export-service-'))
  const archive = join(root, 'archive')
  const history = join(root, 'history')
  mkdirSync(archive, { mode: 0o700 }); chmodSync(archive, 0o700); mkdirSync(history)
  const sources = { pi: { project: 'demo', kind: 'pi' as const, root: history }, hidden: { project: 'other', kind: 'pi' as const, root: '/not-present' } }
  const service = new ExportService(archive, { owner: ['demo'], outsider: ['other'] }, sources)
  const session = (id: string, text: string) => writeFileSync(join(history, `${id}.jsonl`), [
    { type: 'session', version: 3, id, timestamp: '2026-12-01T00:00:00Z' },
    { type: 'message', id: 'm', timestamp: '2026-12-01T00:00:01Z', message: { role: 'user', content: text } },
  ].map(record => JSON.stringify(record)).join('\n') + '\n')
  return { root, archive, history, sources, service, session, close: () => rmSync(root, { recursive: true, force: true }) }
}

test('export service authorizes named sources before touching source files', () => {
  const f = fixture()
  try {
    assert.deepEqual(f.service.sources('owner', 'demo').map(s => s.id), ['pi'])
    assert.throws(() => f.service.run('outsider', 'demo', 'pi'), /forbidden/)
    assert.throws(() => f.service.run('owner', 'demo', 'hidden'), /forbidden/)
    assert.throws(() => f.service.run('owner', 'demo', '../../history'), /forbidden/)
    assert.throws(() => f.service.list('outsider', 'demo', 'pi'), /forbidden/)
  } finally { f.close() }
})

test('paged native export retries safely and archived queries survive unavailable sources', () => {
  const f = fixture()
  try {
    f.session('a', 'first needle'); f.session('b', 'second needle')
    const first = f.service.run('owner', 'demo', 'pi', 1)
    assert.ok(first.exported[0].id.startsWith('a#file:'))
    assert.ok(first.nextCursor)
    const second = f.service.run('owner', 'demo', 'pi', 1, first.nextCursor!)
    assert.ok(second.exported[0].id.startsWith('b#file:'))
    assert.equal(second.nextCursor, null)
    f.service.run('owner', 'demo', 'pi', 1)
    rmSync(f.history, { recursive: true })
    assert.equal(f.service.list('owner', 'demo', 'pi').conversations.length, 2)
    assert.equal(f.service.read('owner', 'demo', 'pi', first.exported[0].id).messages.length, 1)
    assert.equal(f.service.search('owner', 'demo', 'pi', 'needle').matches.length, 2)
  } finally { f.close() }
})

test('export reports file failures without data/path leakage and refuses stale cursors', () => {
  const f = fixture()
  try {
    f.session('a', 'good')
    writeFileSync(join(f.history, 'bad.jsonl'), '{"secret":"do not reveal"')
    const result = f.service.run('owner', 'demo', 'pi', 10)
    assert.equal(result.exported.length, 1)
    assert.equal(result.errors.length, 1)
    assert.equal(result.errors[0].code, 'invalid_source')
    assert.doesNotMatch(JSON.stringify(result), /do not reveal|bridge-export-service-/)
    const first = f.service.run('owner', 'demo', 'pi', 1)
    f.session('new', 'new message')
    assert.throws(() => f.service.run('owner', 'demo', 'pi', 1, first.nextCursor!), /cursor/)
  } finally { f.close() }
})

test('reconfigured source roots do not merge unrelated profiles into the same archive', () => {
  const f = fixture()
  try {
    f.session('same', 'old profile')
    f.service.run('owner', 'demo', 'pi')
    const second = join(f.root, 'second'); mkdirSync(second)
    const changed = new ExportService(f.archive, { owner: ['demo'] }, { pi: { ...f.sources.pi, root: second } })
    assert.equal(changed.list('owner', 'demo', 'pi').conversations.length, 0)
  } finally { f.close() }
})

test('multiple rollout files for the same native thread retain distinct messages and raw records', () => {
  const f = fixture()
  try {
    for (const [name, text] of [['rollout-one.jsonl', 'original'], ['rollout-two.jsonl', 'reverted']]) {
      writeFileSync(join(f.history, name), [
        { type: 'session_meta', payload: { id: 'same-thread' } },
        { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } },
      ].map(record => JSON.stringify(record)).join('\n') + '\n')
    }
    const service = new ExportService(f.archive, { owner: ['demo'] }, { codex: { project: 'demo', kind: 'codex', root: f.history } })
    const result = service.run('owner', 'demo', 'codex')
    assert.deepEqual(result.errors, [])
    const listed = service.list('owner', 'demo', 'codex').conversations
    assert.equal(listed.length, 2)
    assert.deepEqual(listed.map(c => service.read('owner', 'demo', 'codex', c.id).messages[0].content).sort(), ['original', 'reverted'])
  } finally { f.close() }
})

test('source and archive trees cannot overlap, including through ancestor aliases', () => {
  const f = fixture()
  try {
    assert.throws(() => new ExportService(f.archive, { owner: ['demo'] }, {
      pi: { project: 'demo', kind: 'pi', root: f.root },
    }), /overlap/)
    assert.throws(() => new ExportService(f.archive, { owner: ['demo'] }, {
      pi: { project: 'demo', kind: 'pi', root: join(f.archive, 'sessions') },
    }), /overlap/)
  } finally { f.close() }
})
