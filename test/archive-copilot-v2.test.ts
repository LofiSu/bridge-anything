import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {ExportService} from '../src/archive/export.ts'
import {ExportV2Service} from '../src/archive/export-v2.ts'

test('Copilot exports linked history and referenced binary assets for offline authorized reads', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bridge-copilot-')))
  try {
    const source = join(root, 'session-state'), workspace = join(root, 'workspace'), archive = join(root, 'archive')
    mkdirSync(source, {mode: 0o700})
    mkdirSync(archive, {mode: 0o700})
    const data = Buffer.from([0, 1, 254, 255])
    const assetId = 'sha256:' + createHash('sha256').update(data).digest('hex')
    const row = (id: string, type: string, data: unknown, extra = {}) =>
      ({id, type, data, timestamp: '2026-12-08T00:00:00Z', parentId: null, ...extra})
    for (const [id, cwd] of [['a', workspace], ['b', workspace], ['foreign', workspace + '-other']]) {
      const dir = join(source, id!)
      mkdirSync(dir, {mode: 0o700})
      const start = row('start', 'session.start', {sessionId: id, context: {cwd}})
      const write = (name: string, rows: unknown[]) => writeFileSync(join(dir, name), rows.map(item => JSON.stringify(item)).join('\n'))
      write('events.1.jsonl', [start,
        row('asset', 'session.binary_asset', {assetId, data: data.toString('base64'), byteLength: data.length, mimeType: 'image/png', type: 'image'}),
        row('prompt', 'user.message', {content: 'question ' + id, attachments: [{type: 'blob', assetId, byteLength: data.length, mimeType: 'image/png'}]})])
      write('events.jsonl', [row('link', 'session.journal_link', {sessionId: id, previousFile: 'events.1.jsonl', version: 1}),
        {...start, checkpoint: true}, row('answer', 'assistant.message', {content: 'answer ' + id, messageId: 'answer'}),
        row('tool', 'tool.execution_complete', {success: true, toolCallId: 'call', result: {content: 'tool output',
          binaryResultsForLlm: [{type: 'image', assetId, byteLength: data.length, mimeType: 'image/png'}],
          contents: [{type: 'image', data: data.toString('base64'), mimeType: 'image/png'}]}}),
        row('text-tool', 'tool.execution_complete', {success: true, toolCallId: 'text-call', result: {content: 'done',
          contents: [{type: 'text', text: 'done'}, {type: 'shell_exit', exitCode: 0}]}})])
      write('events.99.jsonl', [row('orphan', 'user.message', {content: 'must not import orphan'})])
    }
    const grants = {owner: ['demo'], outsider: []}
    const configured = {project: 'demo', kind: 'copilot-cli' as const, root: source, workspace}
    const service = new ExportV2Service(archive, new ExportService(archive, grants, {copilot: configured}), grants)
    const first = await service.run('owner', 'demo', 'copilot', 1)
    assert.equal(first.status.state, 'paused')
    await assert.rejects(service.run('owner', 'demo', 'copilot', 1, first.status.job, 'A'.repeat(43)), /invalid_token/)
    const result = await service.run('owner', 'demo', 'copilot', 10, first.status.job, first.status.resume!)
    assert.equal(result.status.state, 'published')
    assert.equal(result.status.counts.failures, 0)
    assert.equal(result.status.counts.missing, 0)
    const refreshed = await service.run('owner', 'demo', 'copilot', 10)
    assert.equal(refreshed.status.state, 'published')
    rmSync(source, {recursive: true})
    const list = await service.query('owner', 'demo', 'copilot', {type: 'list'})
    assert.equal(list.items.length, 2)
    const conversation = list.items[0]!.id
    const records = await service.query('owner', 'demo', 'copilot', {type: 'records', conversation})
    const prompt = records.items.find(item => item.id === 'prompt')!
    const tool = records.items.find(item => item.id === 'tool')!
    assert.equal(tool.attachments.length, 1)
    assert.deepEqual(await service.attachmentBytes('owner', 'demo', 'copilot', conversation, tool.id, 0), data)
    assert.deepEqual(await service.attachmentBytes('owner', 'demo', 'copilot', conversation, prompt.id, 0), data)
    await assert.rejects(service.attachmentBytes('outsider', 'demo', 'copilot', conversation, prompt.id, 0), /forbidden/)
    assert.deepEqual((await service.query('owner', 'demo', 'copilot', {type: 'search', text: 'foreign'})).items, [])
    assert.deepEqual((await service.query('owner', 'demo', 'copilot', {type: 'search', text: 'orphan'})).items, [])
  } finally {rmSync(root, {recursive: true, force: true})}
})
