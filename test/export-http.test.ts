import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ExportService } from '../src/archive/export.ts'
import { Bridge } from '../src/core/bridge.ts'
import { startHttp } from '../src/mcp/http.ts'

test('HTTP archive tools derive project authorization from authenticated principals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bridge-export-http-'))
  const archive = join(root, 'archive'); mkdirSync(archive); chmodSync(archive, 0o700)
  const history = join(root, 'history'); mkdirSync(history)
  writeFileSync(join(history, 'session.jsonl'), JSON.stringify({ type: 'session', version: 3, id: 'session' }) + '\n')
  const grants = { owner: ['demo'], outsider: ['other'] }
  const bridge = new Bridge(':memory:', grants)
  const service = new ExportService(archive, grants, { pi: { kind: 'pi', project: 'demo', root: history } })
  const http = await startHttp(bridge, new Map([['owner-secret', 'owner'], ['outsider-secret', 'outsider']]), 0, new Map(), undefined, service)
  const clients = ['owner', 'outsider'].map(name => new Client({ name, version: '1' }))
  try {
    for (const [index, principal] of ['owner', 'outsider'].entries()) await clients[index].connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${http.port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${principal}-secret` } },
    }))
    const denied = await clients[1].callTool({ name: 'export_run', arguments: { project: 'demo', source: 'pi' } })
    assert.equal(denied.isError, true)
    const exported = await clients[0].callTool({ name: 'export_run', arguments: { project: 'demo', source: 'pi' } })
    assert.equal(exported.isError, undefined)
    assert.equal((CallToolResultSchema.parse(exported).structuredContent?.exported as unknown[]).length, 1)
    const list = await clients[0].callTool({ name: 'archive_list', arguments: { project: 'demo', source: 'pi' } })
    assert.equal((CallToolResultSchema.parse(list).structuredContent?.conversations as unknown[]).length, 1)
    const privateRead = await clients[1].callTool({ name: 'archive_list', arguments: { project: 'demo', source: 'pi' } })
    assert.equal(privateRead.isError, true)
  } finally {
    await Promise.allSettled(clients.map(client => client.close()))
    await http.close(); bridge.close(); rmSync(root, { recursive: true, force: true })
  }
})
