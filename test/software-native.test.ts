import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Bridge } from '../src/core/bridge.ts'
import { createMcpServer } from '../src/mcp/server.ts'
import { SoftwareService, type SoftwareSpec, type BackendBinding } from '../src/software/service.ts'

const git = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
function command(cwd: string, args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(git, args, { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: cwd, ...env } })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bridge-software-')))
  const repo = join(root, 'repo'), output = join(root, 'generated')
  mkdirSync(repo); mkdirSync(output)
  command(repo, ['init', '-q'])
  writeFileSync(join(repo, 'note.txt'), 'Native Bridge archive\n')
  command(repo, ['add', 'note.txt'])
  command(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture'])
  const specs: SoftwareSpec[] = [
    { id: 'git-fixture', revision: 'v1', title: 'Git fixture', operations: [
      { id: 'hash', description: 'Hash exact stdin bytes', effect: 'read', input: { content: { type: 'string', maxBytes: 1000 } }, args: [{ literal: 'hash-object' }, { literal: '--stdin' }], stdinField: 'content', output: 'text' },
      { id: 'archive', description: 'Archive committed revision', effect: 'read', input: {}, args: [{ literal: 'archive' }, { literal: '--format=tar' }, { literal: 'HEAD' }], output: 'base64' },
    ] },
    { id: 'echo-fixture', revision: 'v1', title: 'Independent echo', operations: [
      { id: 'echo', description: 'Return literal input argument', effect: 'read', input: { content: { type: 'string', maxBytes: 1000 } }, args: [{ literal: '-e' }, { literal: 'process.stdout.write(process.argv[1])' }, { field: 'content' }], output: 'text' },
      { id: 'flood', description: 'Produce bounded output failure', effect: 'read', input: {}, args: [{ literal: '-e' }, { literal: 'process.stdout.write("x".repeat(50000))' }], output: 'text' },
      { id: 'wait', description: 'Wait for cancellation', effect: 'read', input: {}, args: [{ literal: '-e' }, { literal: 'setTimeout(() => process.stdout.write("done"), 30000)' }], output: 'text' },
      { id: 'invalid-text', description: 'Emit invalid UTF-8', effect: 'read', input: {}, args: [{ literal: '-e' }, { literal: 'process.stdout.write(Buffer.from([0xff]))' }], output: 'text' },
    ] },
  ]
  const env = { PATH: '/usr/bin:/bin', HOME: repo }
  const bindings: BackendBinding[] = [
    { id: 'git-local', project: 'p', software: 'git-fixture', revision: 'v1', command: git, cwd: repo, operations: ['hash', 'archive'], timeoutMs: 10000, outputBytes: 32768, env },
    { id: 'echo-local', project: 'p', software: 'echo-fixture', revision: 'v1', command: process.execPath, cwd: repo, operations: ['echo', 'flood', 'wait', 'invalid-text'], timeoutMs: 10000, outputBytes: 32768, env },
  ]
  return { root, repo, output, specs, bindings }
}

test('native software runs real Git, generated CLI and independent backend', async () => {
  const f = fixture(), grants = { owner: ['p'], stranger: ['other'] }
  const service = new SoftwareService(f.specs, f.bindings, grants, f.output)
  assert.deepEqual(service.list('owner', 'p').items.map(item => item.binding), ['echo-local', 'git-local'])
  assert.throws(() => service.list('stranger', 'p'), /forbidden/)
  const content = 'hello $(touch SHOULD_NOT_EXIST); 🌐\n'
  const expected = createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest('hex')
  const hash = await service.run('owner', 'p', 'git-local', 'hash', 'v1', { content })
  assert.equal(hash.output.trim(), expected)
  const archive = await service.run('owner', 'p', 'git-local', 'archive', 'v1', {})
  const tar = Buffer.from(archive.output, 'base64')
  assert.equal(tar.subarray(257, 262).toString(), 'ustar')
  const entries = spawnSync('tar', ['-tf', '-'], { input: tar, encoding: 'utf8' })
  assert.equal(entries.status, 0, entries.stderr)
  assert.deepEqual(entries.stdout.trim().split('\n'), ['note.txt'])
  const extracted = spawnSync('tar', ['-xOf', '-', 'note.txt'], { input: tar, encoding: 'utf8' })
  assert.equal(extracted.status, 0, extracted.stderr)
  assert.equal(extracted.stdout, 'Native Bridge archive\n')
  assert.equal(archive.sha256, createHash('sha256').update(tar).digest('hex'))
  const literal = '$(touch nope); --help'
  assert.equal((await service.run('owner', 'p', 'echo-local', 'echo', 'v1', { content: literal })).output, literal)
  await assert.rejects(service.run('stranger', 'p', 'git-local', 'hash', 'v1', { content }), /forbidden/)
  await assert.rejects(service.run('owner', 'p', 'git-local', 'hash', 'v0', { content }), /revision conflict/)
  await assert.rejects(service.run('owner', 'p', 'git-local', 'hash', 'v1', { content, command: '/bin/sh' }), /input fields/)
  await assert.rejects(service.run('owner', 'p', 'git-local', 'missing', 'v1', {}), /operation not found/)
  await assert.rejects(service.run('owner', 'p', 'echo-local', 'echo', 'v1', { content: '--require=unsafe' }), /option-like input refused/)
  await assert.rejects(service.run('owner', 'p', 'echo-local', 'echo', 'v1', { content: '\ud800' }), /invalid software input value/)
  await assert.rejects(service.run('owner', 'p', 'echo-local', 'flood', 'v1', {}), /output limit exceeded/)
  await assert.rejects(service.run('owner', 'p', 'echo-local', 'invalid-text', 'v1', {}), /invalid UTF-8/)
  const controller = new AbortController()
  const pending = service.run('owner', 'p', 'echo-local', 'wait', 'v1', {}, controller.signal)
  controller.abort()
  await assert.rejects(pending, /cancelled/)

  const bridge = new Bridge(join(f.root, 'bridge.sqlite'), grants)
  const server = createMcpServer(bridge, 'owner', undefined, service)
  const client = new Client({ name: 'software-test', version: '1' })
  const [local, remote] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(remote); await client.connect(local)
    const listed = await client.listTools()
    assert.ok(listed.tools.some(tool => tool.name === 'software_run'))
    const called = await client.callTool({ name: 'software_run', arguments: { project: 'p', binding: 'git-local', operation: 'hash', revision: 'v1', input: { content } } })
    assert.equal((called.structuredContent as { output: string }).output.trim(), expected)
    const generated = service.generate('owner', 'p', 'git-local')
    assert.deepEqual(service.generate('owner', 'p', 'git-local'), generated)
    const help = spawnSync(process.execPath, [join(generated.path, 'cli.mjs'), '--help'], { cwd: f.root, encoding: 'utf8' })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /hash: Hash exact stdin bytes/)
    assert.match(help.stdout, /archive: Archive committed revision/)
    const config = join(f.root, 'bridge.json')
    writeFileSync(config, JSON.stringify({ database: 'bridge-cli.sqlite', grants, software: { specs: f.specs, bindings: f.bindings.map(({ env: _env, ...binding }) => ({ ...binding, inheritEnv: [] })), outputRoot: f.output } }))
    const invocationEnv = { ...process.env, BRIDGE_ANYTHING_CLI: resolve('src/cli.ts'), BRIDGE_ANYTHING_CONFIG: config, BRIDGE_ANYTHING_PRINCIPAL: 'owner' }
    const cliHash = spawnSync(process.execPath, [join(generated.path, 'cli.mjs'), 'hash', JSON.stringify({ content })], { cwd: f.root, env: invocationEnv, encoding: 'utf8' })
    assert.equal(cliHash.status, 0, cliHash.stderr)
    assert.equal(JSON.parse(cliHash.stdout).output.trim(), expected)
    const cliArchive = spawnSync(process.execPath, [join(generated.path, 'cli.mjs'), 'archive'], { cwd: f.root, env: invocationEnv, encoding: 'utf8' })
    assert.equal(cliArchive.status, 0, cliArchive.stderr)
    assert.deepEqual(Buffer.from(JSON.parse(cliArchive.stdout).output, 'base64'), tar)
    const manifest = JSON.parse(readFileSync(join(generated.path, 'manifest.json'), 'utf8'))
    assert.deepEqual(manifest.operations.map((operation: { id: string }) => operation.id), ['hash', 'archive'])
  } finally {
    await Promise.allSettled([client.close(), server.close()]); bridge.close()
  }
})

test('large accepted catalogs page software info within the MCP response budget', async () => {
  const f = fixture()
  const operations = Array.from({ length: 256 }, (_, i) => ({
    id: `operation${String(i).padStart(3, '0')}`, description: 'd'.repeat(1024), effect: 'read' as const,
    input: {}, args: [{ literal: '--version' }], output: 'text' as const,
  }))
  const specs: SoftwareSpec[] = [{ id: 'large', revision: 'v1', title: 'Large catalog', operations }]
  const bindings: BackendBinding[] = [{ id: 'large-local', project: 'p', software: 'large', revision: 'v1', command: git, cwd: f.repo, operations: operations.map(item => item.id), timeoutMs: 1000, outputBytes: 1000, env: {} }]
  const service = new SoftwareService(specs, bindings, { owner: ['p'] })
  let cursor: string | undefined, count = 0, pages = 0
  do {
    const info = service.info('owner', 'p', 'large-local', 100, cursor)
    const wire = { content: [{ type: 'text', text: JSON.stringify(info) }], structuredContent: info }
    assert.ok(Buffer.byteLength(JSON.stringify(wire)) <= 262144)
    assert.ok(info.operations.length > 0)
    count += info.operations.length; pages++
    cursor = info.nextCursor ?? undefined
  } while (cursor)
  assert.equal(count, 256)
  assert.ok(pages >= 3)
})

test('timeout bounds inherited pipes and reports uncertain detached effects', async () => {
  if (process.platform === 'win32') return
  const f = fixture()
  const marker = join(f.root, 'descendant-marker')
  const childCode = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'late'), 700)`
  const parentCode = (detached: boolean) => `const child=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{stdio:'inherit',detached:${detached}});child.unref();setInterval(()=>{},1000)`
  const specs: SoftwareSpec[] = [{ id: 'tree', revision: 'v1', title: 'Tree', operations: [
    { id: 'joined', description: 'Joined descendant', effect: 'write', input: {}, args: [{ literal: '-e' }, { literal: parentCode(false) }], output: 'text' },
    { id: 'detached', description: 'Detached descendant', effect: 'write', input: {}, args: [{ literal: '-e' }, { literal: parentCode(true) }], output: 'text' },
  ] }]
  const bindings: BackendBinding[] = [{ id: 'tree-local', project: 'p', software: 'tree', revision: 'v1', command: process.execPath, cwd: f.repo, operations: ['joined', 'detached'], timeoutMs: 200, outputBytes: 1024, env: { PATH: '/usr/bin:/bin' } }]
  const service = new SoftwareService(specs, bindings, { owner: ['p'] })
  let start = Date.now()
  await assert.rejects(service.run('owner', 'p', 'tree-local', 'joined', 'v1', {}), /effects may continue/)
  assert.ok(Date.now() - start < 500, 'inherited pipe must not hold request open')
  await new Promise(resolve => setTimeout(resolve, 850))
  assert.equal(existsSync(marker), false, 'process group child must be terminated')
  start = Date.now()
  await assert.rejects(service.run('owner', 'p', 'tree-local', 'detached', 'v1', {}), /effects may continue/)
  assert.ok(Date.now() - start < 500)
  await new Promise(resolve => setTimeout(resolve, 850))
  assert.equal(existsSync(marker), true, 'escaped effects must be described as uncertain')
})

test('generated output rejects final and ancestor symlinks including a later swap', () => {
  const f = fixture()
  const outside = join(f.root, 'outside'), outer = join(f.root, 'outer')
  mkdirSync(outside); mkdirSync(outer); mkdirSync(join(outside, 'exports'))
  symlinkSync(outside, join(outer, 'alias'))
  const service = new SoftwareService(f.specs, f.bindings, { owner: ['p'] }, join(outer, 'alias', 'exports'))
  assert.throws(() => service.generate('owner', 'p', 'git-local'), /symlink|output root/)
  assert.equal(existsSync(join(outside, 'exports', 'git-fixture-git-local-v1')), false)
  const safe = join(outer, 'safe')
  mkdirSync(safe); mkdirSync(join(safe, 'exports'))
  const later = new SoftwareService(f.specs, f.bindings, { owner: ['p'] }, join(safe, 'exports'))
  renameSync(safe, join(outer, 'old-safe'))
  symlinkSync(outside, safe)
  assert.throws(() => later.generate('owner', 'p', 'git-local'), /symlink|output root/)
})
