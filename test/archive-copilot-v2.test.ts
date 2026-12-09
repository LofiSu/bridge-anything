import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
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
        row('prompt', 'user.message', {content: 'question ' + id, attachments: [
          {type: 'file', path: '/unavailable/native-image.png', displayName: 'native-image.png', assetId, byteLength: data.length, mimeType: 'image/png'},
          {type: 'blob', assetId, byteLength: data.length, mimeType: 'image/png'}]})])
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

test('Copilot CLI resumes across processes and MCP reads physical history offline', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bridge-copilot-cli-')))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const source = join(root, 'session-state'), workspace = join(root, 'workspace'), archive = join(root, 'archive')
  mkdirSync(source, {mode: 0o700})
  mkdirSync(archive, {mode: 0o700})
  const row = (id: string, type: string, data: unknown, extra = {}) =>
    ({id, type, data, timestamp: '2026-12-08T00:00:00Z', parentId: null, ...extra})
  for (const sessionId of ['first', 'second']) {
    const dir = join(source, sessionId)
    mkdirSync(dir, {mode: 0o700})
    const start = row('start', 'session.start', {sessionId, context: {cwd: workspace}})
    writeFileSync(join(dir, 'events.1.jsonl'), [start, row('prompt', 'user.message', {content: 'offline Copilot prompt'})].map(value => JSON.stringify(value)).join('\n'))
    writeFileSync(join(dir, 'events.jsonl'), [
      row('link', 'session.journal_link', {sessionId, previousFile: 'events.1.jsonl', version: 1}),
      {...start, checkpoint: true}, row('answer', 'assistant.message', {content: 'offline Copilot answer', messageId: 'answer'})
    ].map(value => JSON.stringify(value)).join('\n'))
  }
  const config = join(root, 'bridge.json'), cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  const selection = {project: 'demo', source: 'copilot'}
  writeFileSync(config, JSON.stringify({database: 'bridge.sqlite', grants: {owner: ['demo'], outsider: []},
    archive: {root: archive, sources: {copilot: {project: 'demo', kind: 'copilot-cli', root: source, workspace}}}}))
  const call = async (args: object) => {
    const {stdout} = await promisify(execFile)(process.execPath, [cli, 'call', config, 'owner', 'export_v2_run', JSON.stringify(args)])
    return JSON.parse(stdout)
  }
  const first = await call({...selection, limit: 1})
  assert.equal(first.status.state, 'paused')
  const final = await call({...selection, limit: 1, job: first.status.job, token: first.status.resume})
  assert.equal(final.status.state, 'published')
  rmSync(source, {recursive: true})
  const client = new Client({name: 'copilot-offline-test', version: '1'})
  try {
    await client.connect(new StdioClientTransport({command: process.execPath, args: [cli, 'mcp', config, 'owner'], stderr: 'pipe'}))
    const result = await client.callTool({name: 'archive_v2_search', arguments: {...selection, text: 'offline Copilot answer'}})
    assert.equal(result.isError, undefined)
    const hits = (result.structuredContent as {items: {conversation: string; message: string}[]}).items
    assert.equal(hits.length, 2)
    const rawResult = await client.callTool({name: 'archive_v2_raw', arguments: {...selection, conversation: hits[0]!.conversation}})
    assert.equal(rawResult.isError, undefined)
    const raw = JSON.parse(Buffer.from((rawResult.structuredContent as {data: string}).data, 'base64').toString())
    assert.deepEqual(raw.events.map((record: {event: {type: string}}) => record.event.type),
      ['session.start', 'user.message', 'session.journal_link', 'session.start', 'assistant.message'])
  } finally {await client.close()}
})
