import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export type Field = { type: 'string'; maxBytes: number } | { type: 'integer'; min: number; max: number } | { type: 'boolean' }
export type Arg = { literal: string } | { field: string }
export type Operation = { id: string; description: string; effect: 'read' | 'write'; input: Record<string, Field>; args: Arg[]; stdinField?: string; output: 'text' | 'base64' }
export type SoftwareSpec = { id: string; revision: string; title: string; operations: Operation[] }
export type BackendBinding = { id: string; project: string; software: string; revision: string; command: string; cwd: string; operations: string[]; timeoutMs: number; outputBytes: number; env: Record<string, string> }

const idPattern = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/
function validId(value: string): void { if (!idPattern.test(value)) throw new Error('invalid software identifier') }
function unique(values: string[]): void { if (new Set(values).size !== values.length) throw new Error('duplicate software identifier') }
function jsonBytes(value: unknown): number { return Buffer.byteLength(JSON.stringify(value)) }
const wireBytes = (value: unknown) => jsonBytes({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value })
const wireLimit = 260000
function outputRootIdentity(root: string): string {
  let current = root
  for (;;) {
    const entry = lstatSync(current)
    if (entry.isSymbolicLink()) throw new Error('software output root has a symlink ancestor')
    if (!entry.isDirectory()) throw new Error('invalid software output root')
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  if (realpathSync(root) !== root) throw new Error('invalid software output root')
  const stat = lstatSync(root)
  return `${stat.dev}:${stat.ino}`
}
function page<T, R extends Record<string, unknown>>(rows: T[], start: number, limit: number, cursorOf: (item: T) => string, envelope: (items: T[], nextCursor: string | null) => R): R {
  const items: T[] = []
  while (start + items.length < rows.length && items.length < limit) {
    const next = rows[start + items.length]
    const candidate = [...items, next]
    const cursor = start + candidate.length < rows.length ? cursorOf(next) : null
    if (wireBytes(envelope(candidate, cursor)) > wireLimit) break
    items.push(next)
  }
  if (items.length === 0 && start < rows.length) throw new Error('software metadata exceeds response budget')
  const nextCursor = start + items.length < rows.length ? cursorOf(items.at(-1)!) : null
  return envelope(items, nextCursor)
}

export function validateCatalog(specs: SoftwareSpec[], bindings: BackendBinding[]): void {
  if (specs.length > 256 || bindings.length > 256) throw new Error('software catalog too large')
  unique(specs.map(spec => JSON.stringify([spec.id, spec.revision]))); unique(bindings.map(binding => binding.id))
  for (const spec of specs) {
    validId(spec.id); validId(spec.revision)
    if (!spec.title || Buffer.byteLength(spec.title) > 256 || spec.operations.length > 256) throw new Error('invalid software spec')
    unique(spec.operations.map(operation => operation.id))
    for (const operation of spec.operations) {
      validId(operation.id)
      if (!operation.description || Buffer.byteLength(operation.description) > 1024 || Object.keys(operation.input).length > 64 || operation.args.length > 256) throw new Error('invalid software operation')
      for (const [name, field] of Object.entries(operation.input)) {
        validId(name)
        if (field.type === 'string' && (!Number.isSafeInteger(field.maxBytes) || field.maxBytes < 0 || field.maxBytes > 65536)) throw new Error('invalid software field')
        if (field.type === 'integer' && (!Number.isSafeInteger(field.min) || !Number.isSafeInteger(field.max) || field.min > field.max)) throw new Error('invalid software field')
      }
      for (const arg of operation.args) {
        if ('literal' in arg) {
          if (typeof arg.literal !== 'string' || arg.literal.includes('\0') || Buffer.from(arg.literal).toString('utf8') !== arg.literal || Buffer.byteLength(arg.literal) > 4096) throw new Error('invalid software argument')
        } else if (!Object.hasOwn(operation.input, arg.field)) throw new Error('unknown software argument field')
      }
      if (operation.stdinField && (operation.input[operation.stdinField]?.type !== 'string' || operation.args.some(arg => 'field' in arg && arg.field === operation.stdinField))) throw new Error('invalid software stdin field')
    }
  }
  for (const binding of bindings) {
    validId(binding.id); validId(binding.software); validId(binding.revision)
    const spec = specs.find(item => item.id === binding.software && item.revision === binding.revision)
    if (!spec || !binding.project || !isAbsolute(binding.command) || !isAbsolute(binding.cwd) || binding.operations.length > 256 || !Number.isSafeInteger(binding.timeoutMs) || binding.timeoutMs < 1 || binding.timeoutMs > 600000 || !Number.isSafeInteger(binding.outputBytes) || binding.outputBytes < 1 || binding.outputBytes > 262144) throw new Error('invalid software binding')
    unique(binding.operations)
    if (binding.operations.some(id => !spec.operations.some(operation => operation.id === id))) throw new Error('invalid software binding operation')
    for (const kind of new Set(binding.operations.map(id => spec.operations.find(operation => operation.id === id)!.output))) {
      const count = binding.outputBytes
      if (count > (kind === 'text' ? 26000 : 97500)) throw new Error('software response budget exceeded')
      const output = kind === 'text' ? '\0'.repeat(count) : 'A'.repeat(4 * Math.ceil(count / 3))
      const operation = binding.operations.filter(id => spec.operations.find(item => item.id === id)!.output === kind).sort((a, b) => b.length - a.length)[0]
      if (wireBytes({ binding: binding.id, operation, revision: spec.revision, output, encoding: kind === 'text' ? 'utf8' : 'base64', sha256: '0'.repeat(64), bytes: count }) > wireLimit) throw new Error('software response budget exceeded')
    }
  }
}

export class SoftwareService {
  private readonly specs: SoftwareSpec[]
  private readonly bindings: BackendBinding[]
  private readonly grants: ReadonlyMap<string, ReadonlySet<string>>
  private readonly outputRoot?: string
  constructor(specs: SoftwareSpec[], bindings: BackendBinding[], grants: Readonly<Record<string, readonly string[]>>, outputRoot?: string) {
    const ownedSpecs = structuredClone(specs), ownedBindings = structuredClone(bindings)
    validateCatalog(ownedSpecs, ownedBindings)
    this.specs = ownedSpecs; this.bindings = ownedBindings
    this.grants = new Map(Object.entries(grants).map(([principal, projects]) => [principal, new Set(projects)]))
    this.outputRoot = outputRoot
  }
  private authorize(principal: string, project: string): void {
    if (!this.grants.get(principal)?.has(project)) throw new Error('forbidden')
  }
  list(principal: string, project: string, limit = 20, cursor?: string) {
    this.authorize(principal, project)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid limit')
    const visible = this.bindings.filter(binding => binding.project === project).sort((a, b) => a.id.localeCompare(b.id))
    const start = cursor === undefined ? 0 : visible.findIndex(binding => binding.id === cursor) + 1
    if (cursor !== undefined && start === 0) throw new Error('invalid cursor')
    return page(visible, start, limit, binding => binding.id, (items, nextCursor) => ({ items: items.map(binding => ({ binding: binding.id, software: binding.software, revision: binding.revision, operations: [...binding.operations] })), nextCursor }))
  }
  info(principal: string, project: string, bindingId: string, limit = 20, cursor?: string) {
    const { binding, spec } = this.resolve(principal, project, bindingId)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid limit')
    const visible = spec.operations.filter(operation => binding.operations.includes(operation.id))
    const start = cursor === undefined ? 0 : visible.findIndex(operation => operation.id === cursor) + 1
    if (cursor !== undefined && start === 0) throw new Error('invalid cursor')
    return page(visible, start, limit, operation => operation.id, (items, nextCursor) => ({ binding: binding.id, software: spec.id, revision: spec.revision, title: spec.title, operations: items.map(({ id, description, effect, input, output }) => ({ id, description, effect, input: structuredClone(input), output })), nextCursor }))
  }
  private resolve(principal: string, project: string, bindingId: string) {
    this.authorize(principal, project)
    const binding = this.bindings.find(item => item.id === bindingId && item.project === project)
    if (!binding) throw new Error('software binding not found')
    const spec = this.specs.find(item => item.id === binding.software && item.revision === binding.revision)!
    return { binding, spec }
  }
  async run(principal: string, project: string, bindingId: string, operationId: string, revision: string, input: Record<string, unknown>, signal?: AbortSignal) {
    const { binding, spec } = this.resolve(principal, project, bindingId)
    if (revision !== spec.revision) throw new Error('software revision conflict')
    const operation = spec.operations.find(item => item.id === operationId && binding.operations.includes(item.id))
    if (!operation) throw new Error('software operation not found')
    if (!input || Array.isArray(input) || typeof input !== 'object' || jsonBytes(input) > 65536) throw new Error('invalid software input')
    const names = Object.keys(operation.input)
    if (Object.keys(input).length !== names.length || Object.keys(input).some(name => !Object.hasOwn(operation.input, name))) throw new Error('invalid software input fields')
    const values: Record<string, string> = {}
    for (const name of names) {
      const field = operation.input[name], value = input[name]
      if (field.type === 'string') {
        if (typeof value !== 'string' || value.includes('\0') || Buffer.from(value).toString('utf8') !== value || Buffer.byteLength(value) > field.maxBytes) throw new Error('invalid software input value')
        values[name] = value
      } else if (field.type === 'integer') {
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < field.min || value > field.max) throw new Error('invalid software input value')
        values[name] = String(value)
      } else {
        if (typeof value !== 'boolean') throw new Error('invalid software input value')
        values[name] = String(value)
      }
    }
    const args = operation.args.map((arg, index) => {
      if ('literal' in arg) return arg.literal
      const value = values[arg.field]
      if (operation.input[arg.field].type === 'string' && value.startsWith('-') && !operation.args.slice(0, index).some(previous => 'literal' in previous && previous.literal === '--')) throw new Error('software option-like input refused')
      return value
    })
    if (args.length > 256 || args.reduce((count, arg) => count + Buffer.byteLength(arg), 0) > 65536) throw new Error('software argv too large')
    const stdin = operation.stdinField ? Buffer.from(values[operation.stdinField]) : undefined
    const bytes = await execute(binding, args, stdin, signal)
    let output: string
    if (operation.output === 'text') {
      try { output = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
      catch { throw new Error('software backend emitted invalid UTF-8 text') }
    } else output = bytes.toString('base64')
    const response = { binding: binding.id, operation: operation.id, revision: spec.revision, output, encoding: operation.output === 'text' ? 'utf8' : 'base64', sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }
    if (wireBytes(response) > wireLimit) throw new Error('software response budget exceeded')
    return response
  }
  generate(principal: string, project: string, bindingId: string): { path: string; operations: string[] } {
    const { binding, spec } = this.resolve(principal, project, bindingId)
    if (!this.outputRoot || !isAbsolute(this.outputRoot)) throw new Error('software output root is not configured')
    const root = resolve(this.outputRoot)
    const identity = outputRootIdentity(root)
    const recheck = () => { if (outputRootIdentity(root) !== identity) throw new Error('software output root changed') }
    const key = createHash('sha256').update(JSON.stringify([spec.id, binding.id, spec.revision])).digest('hex')
    const directory = join(root, `software-${key}`)
    const manifest = { project, binding: binding.id, revision: spec.revision, title: spec.title, operations: spec.operations.filter(operation => binding.operations.includes(operation.id)).map(({ id, description, input }) => ({ id, description, input })) }
    const manifestText = JSON.stringify(manifest), cliText = generatedCli()
    const validExisting = () => {
      try {
        recheck()
        if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) return false
        const m = join(directory, 'manifest.json'), c = join(directory, 'cli.mjs')
        return lstatSync(m).isFile() && !lstatSync(m).isSymbolicLink() && lstatSync(c).isFile() && !lstatSync(c).isSymbolicLink() && readFileSync(m, 'utf8') === manifestText && readFileSync(c, 'utf8') === cliText
      } catch { return false }
    }
    if (!validExisting()) {
      const stage = mkdtempSync(join(root, '.bridge-software-'))
      try {
        recheck()
        writeFileSync(join(stage, 'manifest.json'), manifestText, { flag: 'wx', mode: 0o600 })
        writeFileSync(join(stage, 'cli.mjs'), cliText, { flag: 'wx', mode: 0o700 })
        recheck()
        renameSync(stage, directory)
      } catch (error) {
        if (!validExisting()) throw error
      } finally { rmSync(stage, { recursive: true, force: true }) }
      if (!validExisting()) throw new Error('software artifact conflict')
    }
    recheck()
    return { path: directory, operations: manifest.operations.map(operation => operation.id) }
  }
}

function execute(binding: BackendBinding, args: string[], stdin?: Buffer, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolveResult, reject) => {
    if (signal?.aborted) { reject(new Error('software execution cancelled')); return }
    if (process.platform === 'win32') { reject(new Error('software process-tree containment unavailable on this platform')); return }
    const child = spawn(binding.command, args, { cwd: binding.cwd, env: binding.env, shell: false, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const chunks: Buffer[] = [], errors: Buffer[] = []
    let size = 0, settled = false, timer: NodeJS.Timeout | undefined
    const settle = (error?: Error, bytes?: Buffer) => {
      if (settled) return
      settled = true; if (timer) clearTimeout(timer); signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolveResult(bytes!)
    }
    const terminate = (why: string) => {
      if (settled) return
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
      } else child.kill('SIGKILL')
      child.stdout.destroy(); child.stderr.destroy(); child.stdin.destroy()
      settle(new Error(`${why}; descendant effects may continue`))
    }
    const abort = () => terminate('software execution cancelled')
    signal?.addEventListener('abort', abort, { once: true })
    timer = setTimeout(() => terminate('software execution timed out'), binding.timeoutMs)
    const collect = (target: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length
      if (size > binding.outputBytes) terminate('software output limit exceeded')
      else target.push(chunk)
    }
    child.stdout.on('data', collect(chunks))
    child.stderr.on('data', collect(errors))
    child.stdin.on('error', () => {})
    child.on('error', error => settle(error))
    child.on('exit', () => {
      // The leader can exit while same-group descendants keep working with closed stdio.
      if (child.pid) try { process.kill(-child.pid, 'SIGKILL') } catch { /* group already ended */ }
    })
    child.on('close', code => {
      if (code !== 0) settle(new Error(`software backend exited ${code}`))
      else settle(undefined, Buffer.concat(chunks))
    })
    child.stdin.end(stdin)
  })
}

function generatedCli(): string {
  return `#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))
const [operation, input = '{}'] = process.argv.slice(2)
if (!operation || operation === '--help') {
  console.log(manifest.title + '\\n' + manifest.operations.map(item => item.id + ': ' + item.description).join('\\n') + '\\nUsage: cli.mjs <operation> [input-json]')
  process.exit(0)
}
if (!manifest.operations.some(item => item.id === operation)) throw new Error('unknown operation')
const bridge = process.env.BRIDGE_ANYTHING_CLI
const config = process.env.BRIDGE_ANYTHING_CONFIG
const principal = process.env.BRIDGE_ANYTHING_PRINCIPAL
if (!bridge || !config || !principal) throw new Error('Bridge CLI, config and principal environment are required')
const child = spawn(process.execPath, [bridge, 'call', config, principal, 'software_run', JSON.stringify({ project: manifest.project, binding: manifest.binding, operation, revision: manifest.revision, input: JSON.parse(input) })], { detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
const killGroup = signal => {
  if (process.platform !== 'win32' && child.pid) {
    try { process.kill(-child.pid, signal); return } catch {}
  }
  child.kill(signal)
}
let stopping = false, overflow = false, timedOut = false, escalation
const stop = signal => {
  if (stopping) return
  stopping = true
  killGroup(signal)
  escalation = setTimeout(() => killGroup('SIGKILL'), 150)
}
const onInt = () => stop('SIGINT')
const onTerm = () => stop('SIGTERM')
process.once('SIGINT', onInt)
process.once('SIGTERM', onTerm)
const timeout = setTimeout(() => { timedOut = true; stop('SIGTERM') }, 620000)
const stdout = [], stderr = []
let size = 0
const collect = target => value => {
  const remaining = 300000 - size
  if (remaining > 0) target.push(value.subarray(0, remaining))
  size = Math.min(300001, size + value.length)
  if (size > 300000) { overflow = true; stop('SIGTERM') }
}
child.stdout.on('data', collect(stdout))
child.stderr.on('data', collect(stderr))
child.once('exit', () => { if (!stopping) killGroup('SIGKILL') })
let status
try { status = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) }) }
finally {
  if (stopping) killGroup('SIGKILL')
  clearTimeout(timeout)
  if (escalation) clearTimeout(escalation)
  process.off('SIGINT', onInt)
  process.off('SIGTERM', onTerm)
}
if (overflow) throw new Error('Bridge response limit exceeded')
if (timedOut) throw new Error('Bridge execution timed out')
if (status !== 0) throw new Error(Buffer.concat(stderr).toString('utf8').trim() || 'Bridge execution failed')
process.stdout.write(Buffer.concat(stdout))
`
}
