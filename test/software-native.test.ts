import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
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
function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bridge-software-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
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
      { id: 'bom-text', description: 'Preserve UTF-8 BOM', effect: 'read', input: {}, args: [{ literal: '-e' }, { literal: 'process.stdout.write(Buffer.from([0xef,0xbb,0xbf,0x61]))' }], output: 'text' },
      { id: 'signed', description: 'Print signed integer', effect: 'read', input: { count: { type: 'integer', min: -10, max: 10 } }, args: [{ literal: '-e' }, { literal: 'process.stdout.write(process.argv[1])' }, { literal: '--' }, { field: 'count' }], output: 'text' },
    ] },
  ]
  const env = { PATH: '/usr/bin:/bin', HOME: repo }
  const bindings: BackendBinding[] = [
    { id: 'git-local', project: 'p', software: 'git-fixture', revision: 'v1', command: git, cwd: repo, operations: ['hash', 'archive'], timeoutMs: 10000, outputBytes: 18000, env },
    { id: 'echo-local', project: 'p', software: 'echo-fixture', revision: 'v1', command: process.execPath, cwd: repo, operations: ['echo', 'flood', 'wait', 'invalid-text', 'bom-text', 'signed'], timeoutMs: 10000, outputBytes: 18000, env },
  ]
  return { root, repo, output, specs, bindings }
}

test('native software runs real Git, generated CLI and independent backend', async t => {
  const f = fixture(t), grants = { owner: ['p'], stranger: ['other'] }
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
  const bom = await service.run('owner', 'p', 'echo-local', 'bom-text', 'v1', {})
  assert.equal(bom.output, '\ufeffa')
  assert.equal(Buffer.byteLength(bom.output), bom.bytes)
  assert.equal((await service.run('owner', 'p', 'echo-local', 'signed', 'v1', { count: -1 })).output, '-1')
  const controller = new AbortController()
  const pending = service.run('owner', 'p', 'echo-local', 'wait', 'v1', {}, controller.signal)
  controller.abort()
  await assert.rejects(pending, /cancelled/)

  const bridge = new Bridge(join(f.root, 'bridge.sqlite'), grants)
  const server = createMcpServer(bridge, 'owner', undefined, undefined, service)
  const client = new Client({ name: 'software-test', version: '1' })
  const [local, remote] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(remote); await client.connect(local)
    const listed = await client.listTools()
    assert.ok(listed.tools.some(tool => tool.name === 'software_run'))
    const spacedProject = await client.callTool({ name: 'software_list', arguments: { project: 'p ' } })
    assert.equal(spacedProject.isError, true, 'MCP must preserve trailing project whitespace during authorization')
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

test('artifact identities are bounded and distinguish ambiguous identifier tuples', t => {
  const f = fixture(t)
  const makeSpec = (id: string, revision = 'v1'): SoftwareSpec => ({ id, revision, title: 'Artifact', operations: [{ id: 'x', description: 'X', effect: 'read', input: {}, args: [], output: 'text' }] })
  const makeBinding = (id: string, software: string, revision = 'v1'): BackendBinding => ({ id, project: 'p', software, revision, command: git, cwd: f.repo, operations: ['x'], timeoutMs: 1000, outputBytes: 1000, env: {} })
  const long = 'a'.repeat(128), longBinding = 'b'.repeat(128), longRevision = 'r'.repeat(128)
  const service = new SoftwareService([makeSpec('a-b'), makeSpec('a'), makeSpec(long, longRevision)], [makeBinding('c', 'a-b'), makeBinding('b-c', 'a'), makeBinding(longBinding, long, longRevision)], { owner: ['p'] }, f.output)
  const first = service.generate('owner', 'p', 'c')
  const second = service.generate('owner', 'p', 'b-c')
  const third = service.generate('owner', 'p', longBinding)
  assert.notEqual(first.path, second.path)
  assert.ok(Buffer.byteLength(third.path.split('/').at(-1)!) <= 255)
  assert.deepEqual(service.generate('owner', 'p', longBinding), third)
})

test('software grants and catalog data stay isolated from callers', async t => {
  const f = fixture(t)
  const grants = Object.assign(Object.create({ constructor: ['p'] }), { owner: ['p'] }) as Record<string, string[]>
  const service = new SoftwareService(f.specs, f.bindings, grants, f.output)
  assert.throws(() => service.list('constructor', 'p'), /forbidden/)
  const listed = service.list('owner', 'p')
  listed.items[0]!.operations.length = 0
  const info = service.info('owner', 'p', 'echo-local')
  const returnedField = info.operations[0]!.input.content!
  assert.equal(returnedField.type, 'string')
  if (returnedField.type === 'string') returnedField.maxBytes = 1
  f.specs[1]!.operations[0]!.args.length = 0
  f.bindings[1]!.operations.length = 0
  grants.owner.length = 0
  assert.equal((await service.run('owner', 'p', 'echo-local', 'echo', 'v1', { content: 'safe' })).output, 'safe')
  assert.ok(service.list('owner', 'p').items.find(item => item.binding === 'echo-local')!.operations.includes('echo'))
  const storedField = service.info('owner', 'p', 'echo-local').operations[0]!.input.content!
  assert.equal(storedField.type, 'string')
  if (storedField.type === 'string') assert.equal(storedField.maxBytes, 1000)
})

test('backend failure does not disclose stderr', async t => {
  const f = fixture(t)
  const secret = 'fake-secret-credential'
  const spec: SoftwareSpec = { id: 'failure', revision: 'v1', title: 'Failure', operations: [{ id: 'run', description: 'Fail', effect: 'read', input: {}, args: [{ literal: '-e' }, { literal: `process.stderr.write(${JSON.stringify(secret)});process.exit(7)` }], output: 'text' }] }
  const binding: BackendBinding = { id: 'failure-local', project: 'p', software: 'failure', revision: 'v1', command: process.execPath, cwd: f.repo, operations: ['run'], timeoutMs: 1000, outputBytes: 1000, env: {} }
  await assert.rejects(new SoftwareService([spec], [binding], { owner: ['p'] }).run('owner', 'p', binding.id, 'run', 'v1', {}), error => {
    assert.match(String(error), /exited 7/)
    assert.doesNotMatch(String(error), /fake-secret-credential/)
    return true
  })
})

test('accepted output limits fit worst-case duplicated response envelope before execution', t => {
  const f = fixture(t)
  const text: SoftwareSpec = { id: 'wide', revision: 'v1', title: 'Wide', operations: [{ id: 'text', description: 'Text', effect: 'read', input: {}, args: [], output: 'text' }] }
  const binary: SoftwareSpec = { id: 'binary', revision: 'v1', title: 'Binary', operations: [{ id: 'data', description: 'Data', effect: 'read', input: {}, args: [], output: 'base64' }] }
  const binding = (software: string, bytes: number): BackendBinding => ({ id: `${software}-local`, project: 'p', software, revision: 'v1', command: git, cwd: f.repo, operations: [software === 'wide' ? 'text' : 'data'], timeoutMs: 1000, outputBytes: bytes, env: {} })
  assert.throws(() => new SoftwareService([text], [binding('wide', 32768)], { owner: ['p'] }), /response budget/)
  assert.throws(() => new SoftwareService([binary], [binding('binary', 100000)], { owner: ['p'] }), /response budget/)
})

test('successful backend leader cannot leave same-group descendant effects running', async t => {
  if (process.platform === 'win32') return
  const f = fixture(t), marker = join(f.root, 'success-descendant')
  const childCode = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'late'), 700)`
  const parentCode = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{stdio:'ignore'}).unref()`
  const spec: SoftwareSpec = { id: 'success-tree', revision: 'v1', title: 'Tree', operations: [{ id: 'run', description: 'Spawn descendant', effect: 'write', input: {}, args: [{ literal: '-e' }, { literal: parentCode }], output: 'text' }] }
  const binding: BackendBinding = { id: 'success-tree-local', project: 'p', software: 'success-tree', revision: 'v1', command: process.execPath, cwd: f.repo, operations: ['run'], timeoutMs: 2000, outputBytes: 1024, env: { PATH: '/usr/bin:/bin' } }
  await new SoftwareService([spec], [binding], { owner: ['p'] }).run('owner', 'p', binding.id, 'run', 'v1', {})
  await new Promise(resolve => setTimeout(resolve, 850))
  assert.equal(existsSync(marker), false)
})

test('SIGINT on Bridge call and generated CLI cancels active software backend', async t => {
  if (process.platform === 'win32') return
  const f = fixture(t), started = join(f.root, 'started'), effect = join(f.root, 'effect')
  const code = `require('fs').writeFileSync(${JSON.stringify(started)}, 'started');setTimeout(() => require('fs').writeFileSync(${JSON.stringify(effect)}, 'late'), 700)`
  const spec: SoftwareSpec = { id: 'interrupt', revision: 'v1', title: 'Interrupt', operations: [{ id: 'run', description: 'Cancel a backend', effect: 'write', input: {}, args: [{ literal: '-e' }, { literal: code }], output: 'text' }] }
  const binding: BackendBinding = { id: 'interrupt-local', project: 'p', software: 'interrupt', revision: 'v1', command: process.execPath, cwd: f.repo, operations: ['run'], timeoutMs: 5000, outputBytes: 1000, env: {} }
  const config = join(f.root, 'interrupt.json'), bridgeCli = resolve('src/cli.ts')
  writeFileSync(config, JSON.stringify({ database: 'interrupt.sqlite', grants: { owner: ['p'] }, software: { outputRoot: f.output, specs: [spec], bindings: [{ ...binding, inheritEnv: [] }] } }))
  const invocation = { project: 'p', binding: binding.id, operation: 'run', revision: 'v1', input: {} }
  const generated = new SoftwareService([spec], [binding], { owner: ['p'] }, f.output).generate('owner', 'p', binding.id)
  const runs = [
    [bridgeCli, 'call', config, 'owner', 'software_run', JSON.stringify(invocation)],
    [join(generated.path, 'cli.mjs'), 'run'],
  ]
  for (const args of runs) {
    rmSync(started, { force: true }); rmSync(effect, { force: true })
    const child = spawn(process.execPath, args, { cwd: f.root, env: { ...process.env, BRIDGE_ANYTHING_CLI: bridgeCli, BRIDGE_ANYTHING_CONFIG: config, BRIDGE_ANYTHING_PRINCIPAL: 'owner' }, stdio: 'ignore' })
    try {
      for (let i = 0; i < 200 && !existsSync(started); i++) await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(existsSync(started), true, 'backend started')
      child.kill('SIGINT')
      const status = await Promise.race([
        new Promise<number | null>(resolve => child.once('close', resolve)),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('CLI did not exit after SIGINT')), 1500)),
      ])
      assert.notEqual(status, 0)
      await new Promise(resolve => setTimeout(resolve, 850))
      assert.equal(existsSync(effect), false, 'cancelled backend must not finish its delayed write')
    } finally { child.kill('SIGKILL') }
  }
})

test('generated CLI bounds a signal-resistant child after output overflow', async t => {
  const f = fixture(t)
  const generated = new SoftwareService(f.specs, f.bindings, { owner: ['p'] }, f.output).generate('owner', 'p', 'git-local')
  const mock = join(f.root, 'mock-bridge.mjs'), pidFile = join(f.root, 'mock-pid')
  writeFileSync(mock, `import {writeFileSync} from 'node:fs';writeFileSync(process.env.MOCK_PID_FILE, String(process.pid));process.on('SIGTERM',()=>{});process.stdout.write('x'.repeat(1000000));setInterval(()=>{},1000)`)
  const launcher = spawn(process.execPath, [join(generated.path, 'cli.mjs'), 'hash', '{}'], {
    cwd: f.root, stdio: 'ignore',
    env: { ...process.env, BRIDGE_ANYTHING_CLI: mock, BRIDGE_ANYTHING_CONFIG: join(f.root, 'unused.json'), BRIDGE_ANYTHING_PRINCIPAL: 'owner', MOCK_PID_FILE: pidFile },
  })
  try {
    for (let i = 0; i < 100 && !existsSync(pidFile); i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.ok(existsSync(pidFile))
    await new Promise(resolve => setTimeout(resolve, 750))
    assert.notEqual(launcher.exitCode, null, 'overflow must terminate the child and launcher promptly')
    assert.notEqual(launcher.exitCode, 0)
  } finally {
    if (existsSync(pidFile)) try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL') } catch { /* already terminated */ }
    launcher.kill('SIGKILL')
  }
})

test('large accepted catalogs page software info within the MCP response budget', async t => {
  const f = fixture(t)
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

test('timeout bounds inherited pipes and reports uncertain detached effects', async t => {
  if (process.platform === 'win32') return
  const f = fixture(t)
  const marker = join(f.root, 'descendant-marker')
  const childCode = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'late'), 700)`
  const ready = (kind: string) => join(f.root, `${kind}-ready`)
  const parentCode = (kind: string, detached: boolean) => `const child=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{stdio:'inherit',detached:${detached}});child.unref();require('fs').writeFileSync(${JSON.stringify(ready(kind))},'ready');setInterval(()=>{},1000)`
  const specs: SoftwareSpec[] = [{ id: 'tree', revision: 'v1', title: 'Tree', operations: [
    { id: 'joined', description: 'Joined descendant', effect: 'write', input: {}, args: [{ literal: '-e' }, { literal: parentCode('joined', false) }], output: 'text' },
    { id: 'detached', description: 'Detached descendant', effect: 'write', input: {}, args: [{ literal: '-e' }, { literal: parentCode('detached', true) }], output: 'text' },
    { id: 'idle', description: 'Idle backend', effect: 'read', input: {}, args: [{ literal: '-e' }, { literal: 'setInterval(()=>{},1000)' }], output: 'text' },
  ] }]
  const base: BackendBinding = { id: 'tree-local', project: 'p', software: 'tree', revision: 'v1', command: process.execPath, cwd: f.repo, operations: ['joined', 'detached'], timeoutMs: 5000, outputBytes: 1024, env: { PATH: '/usr/bin:/bin' } }
  const bindings: BackendBinding[] = [base, { ...base, id: 'time-local', operations: ['idle'], timeoutMs: 100 }]
  const service = new SoftwareService(specs, bindings, { owner: ['p'] })
  const cancelAfterReady = async (kind: string) => {
    const cancellation = new AbortController()
    const pending = service.run('owner', 'p', 'tree-local', kind, 'v1', {}, cancellation.signal)
    for (let i = 0; i < 200 && !existsSync(ready(kind)); i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(existsSync(ready(kind)), true, `${kind} descendant spawned`)
    const start = Date.now()
    cancellation.abort()
    await assert.rejects(pending, /effects may continue/)
    assert.ok(Date.now() - start < 500, 'inherited pipe must not hold request open')
  }
  await cancelAfterReady('joined')
  await new Promise(resolve => setTimeout(resolve, 850))
  assert.equal(existsSync(marker), false, 'process group child must be terminated')
  await cancelAfterReady('detached')
  await new Promise(resolve => setTimeout(resolve, 850))
  assert.equal(existsSync(marker), true, 'escaped effects must be described as uncertain')
  const started = Date.now()
  await assert.rejects(service.run('owner', 'p', 'time-local', 'idle', 'v1', {}), /timed out/)
  assert.ok(Date.now() - started < 500)
})

test('generated output rejects final and ancestor symlinks including a later swap', t => {
  const f = fixture(t)
  const outside = join(f.root, 'outside'), outer = join(f.root, 'outer')
  mkdirSync(outside); mkdirSync(outer); mkdirSync(join(outside, 'exports'))
  symlinkSync(outside, join(outer, 'alias'))
  const service = new SoftwareService(f.specs, f.bindings, { owner: ['p'] }, join(outer, 'alias', 'exports'))
  assert.throws(() => service.generate('owner', 'p', 'git-local'), /symlink|output root/)
  assert.deepEqual(readdirSync(join(outside, 'exports')), [])
  const safe = join(outer, 'safe')
  mkdirSync(safe); mkdirSync(join(safe, 'exports'))
  const later = new SoftwareService(f.specs, f.bindings, { owner: ['p'] }, join(safe, 'exports'))
  renameSync(safe, join(outer, 'old-safe'))
  symlinkSync(outside, safe)
  assert.throws(() => later.generate('owner', 'p', 'git-local'), /symlink|output root/)
})
