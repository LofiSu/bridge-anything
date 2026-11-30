import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { nativeFiles, readNative } from '../src/archive/native.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'bridge-native-export-'))
  return { root, file: (name: string, records: unknown[]) => {
    const path = join(root, name)
    writeFileSync(path, records.map(record => JSON.stringify(record)).join('\n') + '\n')
    return path
  }, close: () => rmSync(root, { recursive: true, force: true }) }
}

test('Pi v3 reader preserves branch entries, tools and raw source metadata', () => {
  const f = fixture()
  try {
    const path = f.file('pi.jsonl', [
      { type: 'session', version: 3, id: 'pi-session', cwd: '/workspace', timestamp: '2026-12-01T00:00:00Z' },
      { type: 'message', id: 'a', parentId: null, timestamp: '2026-12-01T00:00:01Z', message: { role: 'user', content: 'question', timestamp: 1796083201000 } },
      { type: 'message', id: 'b', parentId: 'a', timestamp: '2026-12-01T00:00:02Z', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }, { type: 'thinking', thinking: 'reasoning' }] } },
      { type: 'message', id: 'c', parentId: 'a', timestamp: '2026-12-01T00:00:03Z', message: { role: 'toolResult', content: [{ type: 'text', text: 'result' }] } },
      { type: 'session_info', id: 'n', parentId: 'c', timestamp: '2026-12-01T00:00:04Z', name: 'Named session' },
    ])
    const c = readNative(f.root, path, 'pi')
    assert.ok(c.id.startsWith('pi-session#file:'))
    assert.equal((c.raw as { nativeConversationId: string }).nativeConversationId, 'pi-session')
    assert.equal(c.title, 'Named session')
    assert.deepEqual(c.messages.map(m => [m.id, m.role, m.content]), [['a', 'user', 'question'], ['b', 'assistant', 'answer'], ['c', 'toolResult', 'result']])
    assert.equal((c.raw as { records: unknown[] }).records.length, 5)
    assert.equal(c.messages[1].timestamp, '2026-12-01T00:00:02Z')
  } finally { f.close() }
})

test('Codex rollout reader exports response items once and retains event records', () => {
  const f = fixture()
  try {
    const path = f.file('rollout-test.jsonl', [
      { type: 'session_meta', timestamp: '2026-12-01T00:00:00Z', payload: { id: 'codex-session', cli_version: 'fixture' } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'question' } },
      { type: 'response_item', timestamp: '2026-12-01T00:00:01Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'question' }] } },
      { type: 'response_item', timestamp: '2026-12-01T00:00:02Z', payload: { type: 'message', id: 'answer-id', role: 'assistant', content: [{ type: 'output_text', text: 'answer' }] } },
    ])
    const c = readNative(f.root, path, 'codex')
    assert.ok(c.id.startsWith('codex-session#file:'))
    assert.equal(c.messages.length, 2)
    assert.equal(c.messages[1].id, 'answer-id')
    assert.equal(c.messages[1].content, 'answer')
    assert.equal((c.raw as { records: unknown[] }).records.length, 4)
    assert.match(c.messages[0].id, /^derived:/)
  } finally { f.close() }
})

test('Claude reader preserves UUIDs, structured tool blocks and message roles', () => {
  const f = fixture()
  try {
    const path = f.file('claude-session.jsonl', [
      { type: 'user', uuid: 'u', sessionId: 'claude-session', timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: 'question' } },
      { type: 'assistant', uuid: 'a', sessionId: 'claude-session', timestamp: '2026-12-01T00:00:01Z', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }, { type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/file' } }] } },
      { type: 'user', uuid: 'r', sessionId: 'claude-session', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'file content' }] } },
    ])
    const c = readNative(f.root, path, 'claude')
    assert.ok(c.id.startsWith('claude-session#file:'))
    assert.deepEqual(c.messages.map(m => m.id), ['u', 'a', 'r'])
    assert.equal(c.messages[1].content, 'answer')
    assert.equal(c.messages[2].content, 'file content')
    assert.equal(c.messages[2].timestamp, null)
    assert.equal((c.messages[1].raw as { message: { content: unknown[] } }).message.content.length, 2)
  } finally { f.close() }
})

test('unknown versions, malformed records, mixed sessions and incomplete final lines fail visibly', () => {
  const f = fixture()
  try {
    assert.throws(() => readNative(f.root, f.file('future.jsonl', [{ type: 'session', version: 99, id: 'x' }]), 'pi'), /unsupported/)
    const truncated = f.file('truncated.jsonl', [{ type: 'session', version: 3, id: 'x' }])
    writeFileSync(truncated, '{"type":')
    assert.throws(() => readNative(f.root, truncated, 'pi'), /invalid/)
    const mixed = f.file('mixed.jsonl', [
      { type: 'user', sessionId: 'one', uuid: 'a', message: { role: 'user', content: 'one' } },
      { type: 'user', sessionId: 'two', uuid: 'b', message: { role: 'user', content: 'two' } },
    ])
    assert.throws(() => readNative(f.root, mixed, 'claude'), /mixed/)
  } finally { f.close() }
})

test('native discovery never follows symlinks or reads files outside the configured root', () => {
  const f = fixture()
  const other = fixture()
  try {
    const path = f.file('session.jsonl', [{ type: 'session', version: 3, id: 'x' }])
    f.file('auth.json', [{ token: 'do not read' }])
    mkdirSync(join(f.root, 'nested'))
    symlinkSync(other.root, join(f.root, 'nested', 'escape'))
    assert.throws(() => nativeFiles(f.root, 'pi'), /unsafe/)
    rmSync(join(f.root, 'nested', 'escape'))
    assert.deepEqual(nativeFiles(f.root, 'pi').map(x => x.relative), ['session.jsonl'])
    const outside = other.file('session.jsonl', [{ type: 'session', version: 3, id: 'outside' }])
    assert.throws(() => readNative(f.root, outside, 'pi'), /outside/)
    symlinkSync(path, join(f.root, 'link.jsonl'))
    assert.throws(() => readNative(f.root, join(f.root, 'link.jsonl'), 'pi'), /unsafe/)
  } finally { f.close(); other.close() }
})

test('Pi custom entries, bash executions and summaries remain searchable text', () => {
  const f = fixture()
  try {
    const path = f.file('extended.jsonl', [
      { type: 'session', version: 3, id: 'extended' },
      { type: 'custom_message', id: 'c', content: [{ type: 'text', text: 'extension text' }], customType: 'fixture', display: true },
      { type: 'message', id: 'b', message: { role: 'bashExecution', command: 'pwd', output: '/workspace', timestamp: 1000 } },
      { type: 'compaction', id: 's', summary: 'old conversation summary' },
      { type: 'branch_summary', id: 'bs', summary: 'another branch summary' },
    ])
    assert.deepEqual(readNative(f.root, path, 'pi').messages.map(m => m.content), [
      'extension text', 'pwd\n/workspace', 'old conversation summary', 'another branch summary',
    ])
  } finally { f.close() }
})
