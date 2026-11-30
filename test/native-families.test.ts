import { assertFilteredArchive } from './projection-fixture.ts'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { appendFileSync, chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ExportService } from '../src/archive/export.ts'
import { nativeFiles, readNative, type NativeKind } from '../src/archive/native.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'bridge-native-family-'))
  const write = (name: string, records: unknown[]) => {
    const path = join(root, name)
    writeFileSync(path, records.map(record => JSON.stringify(record)).join('\n') + '\n')
    return path
  }
  return { root, write, close: () => rmSync(root, { recursive: true, force: true }) }
}
const qoder = [
  { type: 'user', uuid: 'u', sessionId: 'session', timestamp: '2026-12-01T00:00:00.123456Z', message: { role: 'user', content: 'question' } },
  { type: 'assistant', uuid: 'a', sessionId: 'session', parentUuid: 'u', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'call', name: 'Read', input: { file_path: '/fixture/file' } }] } },
  { type: 'user', uuid: 'r', sessionId: 'session', parentUuid: 'a', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call', content: 'tool result' }] } },
  { type: 'assistant', uuid: 'final', sessionId: 'session', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }], usage: { credits: 0.42 } } },
]
const buddy = [
  { type: 'message', id: 'u', sessionId: 'session', timestamp: 1796083200000, role: 'user', content: [{ type: 'input_text', text: '<system-reminder>context</system-reminder>\n<user_query>question</user_query>' }] },
  { type: 'ai-title', id: 'title', sessionId: 'session', aiTitle: 'AI title' },
  { type: 'custom-title', id: 'custom', sessionId: 'session', customTitle: 'Chosen title' },
  { type: 'function_call', id: 'call', callId: 'tool-call', sessionId: 'session', name: 'Read', arguments: { file_path: '/fixture/file' } },
  { type: 'function_call_result', sessionId: 'session', callId: 'tool-call', output: { text: 'tool result' } },
  { type: 'reasoning', sessionId: 'session', content: [{ type: 'reasoning_text', text: 'preserved in raw' }] },
  { type: 'message', id: 'a', sessionId: 'session', timestamp: 1796083201000, role: 'assistant', content: [{ type: 'output_text', text: 'answer' }], providerData: { model: 'fixture', usage: { inputTokens: 42, outputTokens: 7 } } },
  { type: 'ai-title', id: 'later-title', sessionId: 'session', aiTitle: 'Later AI title' },
]

for (const kind of ['qoder', 'qoder-cn'] as const) {
  test(`${kind} exports native UUIDs, tool structure and separate subagent files`, () => {
    const f = fixture()
    try {
      const path = f.write('main.jsonl', qoder)
      mkdirSync(join(f.root, 'subagents'))
      const child = f.write('subagents/agent-child.jsonl', qoder)
      const result = readNative(f.root, path, kind)
      assert.equal(result.messages.length, 4)
      assert.equal(result.messages[2].content, 'tool result')
      assert.equal(result.messages[0].timestamp, '2026-12-01T00:00:00.123456Z')
      assert.equal(result.messages[3].id, 'final')
      assert.notEqual(result.id, readNative(f.root, child, kind).id)
      assert.equal((result.raw as { format: string }).format, kind)
      assert.equal((result.messages[3].raw as typeof qoder[number]).message?.usage?.credits, 0.42)
      assert.equal(nativeFiles(f.root, kind).length, 2)
    } finally { f.close() }
  })
}

for (const kind of ['workbuddy', 'workbuddy-ai', 'codebuddy'] as const) {
  test(`${kind} preserves full message context, tools, title precedence and raw usage`, () => {
    const f = fixture()
    try {
      const result = readNative(f.root, f.write('session.jsonl', buddy), kind)
      assert.equal(result.messages.length, 4)
      assert.equal(result.title, 'Chosen title')
      assert.match(result.messages[0].content, /system-reminder.*context/)
      assert.match(result.messages[0].content, /question/)
      assert.equal(result.messages[0].timestamp, '2026-12-01T00:00:00.000Z')
      assert.match(result.messages[1].content, /Read/)
      assert.equal(result.messages[2].content, 'tool result')
      assert.equal(result.messages[2].role, 'tool')
      assert.match(result.messages[2].id, /^derived:/)
      assert.equal(result.messages[3].content, 'answer')
      assert.equal((result.raw as { records: unknown[] }).records.length, buddy.length)
      assert.deepEqual((result.messages[3].raw as typeof buddy[number]).providerData?.usage, { inputTokens: 42, outputTokens: 7 })
    } finally { f.close() }
  })
}

test('family readers reject mixed sessions and unknown configured formats', () => {
  const f = fixture()
  try {
    const mixed = f.write('mixed.jsonl', [...buddy, { type: 'message', sessionId: 'other', id: 'x', role: 'user', content: 'no' }])
    assert.throws(() => readNative(f.root, mixed, 'workbuddy'), /mixed/)
    assert.throws(() => readNative(f.root, f.write('unknown.jsonl', qoder), 'unknown' as NativeKind), /unsupported/)
  } finally { f.close() }
})

test('append-only updates keep the newest logical item without discarding original raw records', () => {
  const f = fixture()
  try {
    const input = [...buddy, { ...buddy[6], content: [{ type: 'output_text', text: 'updated answer' }] }]
    const result = readNative(f.root, f.write('update.jsonl', input), 'workbuddy')
    assert.equal(result.messages.filter(message => message.id === 'message:a').length, 1)
    assert.equal(result.messages.find(message => message.id === 'message:a')!.content, 'updated answer')
    assert.equal((result.raw as { records: unknown[] }).records.length, input.length)
  } finally { f.close() }
})

test('CLI exports both new storage families and their archives remain queryable offline', async () => {
  const f = fixture()
  const execute = promisify(execFile)
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  try {
    mkdirSync(join(f.root, 'archive')); chmodSync(join(f.root, 'archive'), 0o700)
    for (const [kind, records] of [['qoder', qoder], ['workbuddy', buddy]] as const) {
      mkdirSync(join(f.root, kind))
      f.write(`${kind}/session.jsonl`, records)
    }
    const config = join(f.root, 'bridge.json')
    writeFileSync(config, JSON.stringify({ database: 'bridge.sqlite', grants: { owner: ['demo'], outsider: ['other'] }, archive: {
      root: 'archive', sources: { qoder: { project: 'demo', kind: 'qoder', root: 'qoder' }, buddy: { project: 'demo', kind: 'workbuddy', root: 'workbuddy' } },
    } }))
    const call = async (source: string, name: string, extra: object = {}, principal = 'owner') => JSON.parse((await execute(process.execPath, [cli, 'call', config, principal, name, JSON.stringify({ project: 'demo', source, ...extra })], { timeout: 10_000 })).stdout)
    for (const [source, directory] of [['qoder', 'qoder'], ['buddy', 'workbuddy']]) {
      const exported = await call(source, 'export_run')
      assert.deepEqual(exported.errors, [])
      assert.equal(exported.exported[0].messageCount, 4)
      rmSync(join(f.root, directory), { recursive: true })
      const read = await call(source, 'archive_read', { id: exported.exported[0].id })
      assert.equal(read.messages.length, 4)
      await assert.rejects(call(source, 'archive_list', {}, 'outsider'), /forbidden/)
    }
  } finally { f.close() }
})

test('SDK call and result records sharing a native ID remain distinct and arbitrary tool JSON stays readable', () => {
  const f = fixture()
  try {
    const result = readNative(f.root, f.write('tools.jsonl', [
      { type: 'function_call', id: 'shared', sessionId: 'session', name: 'query', arguments: {} },
      { type: 'function_call_result', id: 'shared', sessionId: 'session', output: [{ path: '/fixture/result', count: 2 }] },
    ]), 'workbuddy')
    assert.equal(result.messages.length, 2)
    assert.notEqual(result.messages[0].id, result.messages[1].id)
    assert.match(result.messages[1].content, /fixture\/result/)
  } finally { f.close() }
})


test('a later native session ID enriches WorkBuddy metadata without duplicating its archived conversation', () => {
  const f = fixture()
  try {
    const archive = join(f.root, 'archive'); mkdirSync(archive); chmodSync(archive, 0o700)
    const history = join(f.root, 'history'); mkdirSync(history)
    const file = f.write('history/session.jsonl', [{ type: 'message', id: 'u', role: 'user', content: 'before metadata' }])
    const service = new ExportService(archive, { owner: ['demo'] }, { buddy: { kind: 'workbuddy', project: 'demo', root: history } })
    const first = service.run('owner', 'demo', 'buddy').exported[0].id
    appendFileSync(file, JSON.stringify({ type: 'message', id: 'a', sessionId: 'native-session', role: 'assistant', content: 'after metadata' }) + '\n')
    const second = service.run('owner', 'demo', 'buddy').exported[0].id
    assert.equal(second, first)
    assert.equal(service.list('owner', 'demo', 'buddy').conversations.length, 1)
    assert.equal(service.read('owner', 'demo', 'buddy', second).messages.length, 2)
    assert.equal((readNative(history, file, 'workbuddy').raw as { nativeConversationId: string }).nativeConversationId, 'native-session')
  } finally { f.close() }
})

for (const kind of ['workbuddy', 'workbuddy-ai', 'codebuddy'] as const) {
  test(`${kind} filters structured tools before projection without interpreting transcript strings`, () => {
    const f = fixture()
    const plain = '{"apiKey":"PLAIN_EXAMPLE"}'
    try {
      const result = readNative(f.root, f.write('filtered.jsonl', [
        { type: 'function_call', id: 'call', callId: 'linked', name: 'query', arguments: { apiKey: 'ARG_CANARY', path: '/fixture', usage: { inputTokens: 42 } } },
        { type: 'function_call_result', id: 'object', callId: 'linked', output: { password: 'OBJECT_CANARY', count: 2 } },
        { type: 'function_call_result', id: 'array', output: [{ accessToken: 'ARRAY_CANARY', count: 3 }] },
        { type: 'function_call', id: 'string', arguments: plain },
        { type: 'function_call_result', id: 'string-result', output: '{"secret":"STRING_RESULT"}' },
        { type: 'function_call_result', id: 'text-result', output: { text: '{"secret":"TEXT_RESULT"}' } },
        { type: 'function_call_result', id: 'blocks', output: [{ type: 'text', text: '{"secret":"BLOCK_RESULT"}' }] },
      ]), kind)
      assert.equal(result.messages[0].id, 'function_call:call')
      assert.match(result.messages[0].content, /query.*\n.*fixture/)
      assert.match(result.messages[0].content, /"inputTokens":42/)
      assert.match(result.messages[1].content, /"count":2/)
      assert.match(result.messages[2].content, /"count":3/)
      assert.equal((result.messages[0].raw as { callId: string }).callId, 'linked')
      assert.equal(result.messages[4].content, '{"secret":"STRING_RESULT"}')
      assert.equal(result.messages[5].content, '{"secret":"TEXT_RESULT"}')
      assert.equal(result.messages[6].content, '{"secret":"BLOCK_RESULT"}')
      assertFilteredArchive(result, ['ARG_CANARY', 'OBJECT_CANARY', 'ARRAY_CANARY'], plain)
    } finally { f.close() }
  })
}
