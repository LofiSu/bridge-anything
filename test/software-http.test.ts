import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Bridge } from '../src/core/bridge.ts'
import { startHttp } from '../src/mcp/http.ts'
import { SoftwareService, type BackendBinding, type SoftwareSpec } from '../src/software/service.ts'

test('HTTP software cancellation uses the authenticated session of the active request', async t => {
  if (process.platform === 'win32') return
  const root = mkdtempSync(join(tmpdir(), 'bridge-software-http-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const started = join(root, 'started'), effect = join(root, 'effect')
  const code = `require('fs').writeFileSync(${JSON.stringify(started)},'ready');setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(effect)},'late'),800)`
  const spec: SoftwareSpec = { id: 'http-fixture', revision: 'v1', title: 'HTTP fixture', operations: [{ id: 'run', description: 'Wait', effect: 'write', input: {}, args: [{ literal: '-e' }, { literal: code }], output: 'text' }] }
  const binding: BackendBinding = { id: 'http-local', project: 'p', software: 'http-fixture', revision: 'v1', command: process.execPath, cwd: root, operations: ['run'], timeoutMs: 5000, outputBytes: 1000, env: {} }
  const grants = { owner: ['p'], intruder: ['q'] }
  const bridge = new Bridge(join(root, 'bridge.sqlite'), grants)
  const software = new SoftwareService([spec], [binding], grants)
  const server = await startHttp(bridge, new Map([['owner-secret', 'owner'], ['intruder-secret', 'intruder']]), 0, new Map(), undefined, undefined, undefined, software)
  const url = `http://127.0.0.1:${server.port}/mcp`
  const ownerTransport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: 'Bearer owner-secret' } } })
  const client = new Client({ name: 'software-http-test', version: '1' })
  try {
    await client.connect(ownerTransport)
    assert.ok(ownerTransport.sessionId)
    const listed = await client.callTool({ name: 'software_list', arguments: { project: 'p' } })
    assert.equal((listed.structuredContent as { items: unknown[] }).items.length, 1)
    const request = { jsonrpc: '2.0', id: 101, method: 'tools/call', params: { name: 'software_run', arguments: { project: 'p', binding: 'http-local', operation: 'run', revision: 'v1', input: {} } } }
    const headers = { Authorization: 'Bearer owner-secret', 'Mcp-Session-Id': ownerTransport.sessionId!, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
    const pendingController = new AbortController()
    const pending = fetch(url, { method: 'POST', headers, body: JSON.stringify(request), signal: pendingController.signal })
    for (let i = 0; i < 200 && !existsSync(started); i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(existsSync(started), true, 'backend started')
    const notification = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 101, reason: 'test' } }
    const denied = await fetch(url, { method: 'POST', headers: { ...headers, Authorization: 'Bearer intruder-secret' }, body: JSON.stringify(notification) })
    assert.equal(denied.status, 404)
    const cancelled = await fetch(url, { method: 'POST', headers, body: JSON.stringify(notification) })
    assert.ok(cancelled.status < 400)
    await new Promise(resolve => setTimeout(resolve, 900))
    assert.equal(existsSync(effect), false, 'cancelled backend must not continue its delayed write')
    pendingController.abort()
    await pending.catch(() => undefined)
  } finally {
    await client.close().catch(() => {})
    await server.close()
    bridge.close()
  }
})
