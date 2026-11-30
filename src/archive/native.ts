import { createHash } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ArchiveConversation } from './store.ts'

export type NativeKind = 'codex' | 'claude' | 'pi'
export interface NativeFile { path: string; relative: string; size: number; modified: number }

type RecordValue = Record<string, unknown>
function object(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid native record')
  return value as RecordValue
}
function string(value: unknown): string {
  if (typeof value !== 'string' || !value.length) throw new Error('invalid native identifier')
  return value
}
function rootPath(root: string): string {
  if (!lstatSync(resolve(root)).isDirectory() || lstatSync(resolve(root)).isSymbolicLink()) throw new Error('unsafe source root')
  return realpathSync(root)
}
function safeFile(root: string, file: string): string {
  const base = rootPath(root)
  let name = relative(resolve(root), resolve(file))
  if (name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) name = relative(base, resolve(file))
  const path = resolve(base, name)
  if (!name || name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) throw new Error('outside configured source root')
  let current = base
  for (const part of name.split(sep)) {
    current = join(current, part)
    if (lstatSync(current).isSymbolicLink()) throw new Error('unsafe source link')
  }
  if (!lstatSync(path).isFile()) throw new Error('unsafe source file')
  return path
}

export function nativeFiles(root: string, kind: NativeKind): NativeFile[] {
  const base = rootPath(root)
  const files: NativeFile[] = []
  let visited = 0
  const walk = (path: string, depth: number) => {
    if (depth > 16) throw new Error('source directory depth limit exceeded')
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (++visited > 100_000) throw new Error('source inventory limit exceeded')
      const file = join(path, entry.name)
      if (entry.isSymbolicLink()) throw new Error('unsafe source link')
      if (entry.isDirectory()) walk(file, depth + 1)
      else if (entry.isFile() && entry.name.endsWith('.jsonl') && (kind !== 'codex' || entry.name.startsWith('rollout-'))) {
        const stat = lstatSync(file)
        files.push({ path: file, relative: relative(base, file), size: stat.size, modified: stat.mtimeMs })
      }
    }
  }
  walk(base, 0)
  return files.sort((a, b) => a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0)
}

function content(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) throw new Error('invalid native message content')
  return value.map(item => {
    const block = object(item)
    if (['text', 'input_text', 'output_text'].includes(String(block.type))) return stringOrEmpty(block.text)
    if (block.type === 'tool_result') return content(block.content ?? '')
    // Images, tool calls, thinking and provider-specific blocks remain in raw.
    return ''
  }).filter(Boolean).join('\n')
}
function stringOrEmpty(value: unknown): string {
  if (typeof value !== 'string') throw new Error('invalid native message text')
  return value
}
function timestamp(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString()
  throw new Error('invalid native timestamp')
}

export function readNative(root: string, file: string, kind: NativeKind): ArchiveConversation {
  const path = safeFile(root, file)
  const sourceFile = relative(rootPath(root), path).split(sep).join('/')
  const fileIdentity = createHash('sha256').update(sourceFile).digest('hex')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  let records: RecordValue[]
  try {
    const before = fstatSync(fd)
    if (before.size > 32 * 1024 * 1024) throw new Error('native file size limit exceeded')
    try {
      records = readFileSync(fd, 'utf8').split(/\r?\n/).filter(line => line.trim().length).map(line => object(JSON.parse(line)))
    } catch { throw new Error('invalid native JSONL') }
    const after = fstatSync(fd)
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('native source changed during read')
  } finally { closeSync(fd) }
  if (!records.length) throw new Error('invalid empty native session')
  let id: string
  let title = basename(path, '.jsonl')
  const messages: ArchiveConversation['messages'] = []
  if (kind === 'pi') {
    const header = records[0]
    if (header.type !== 'session' || header.version !== 3) throw new Error('unsupported Pi session format')
    id = string(header.id)
    for (const entry of records.slice(1)) {
      if (entry.type === 'session') throw new Error('mixed native sessions')
      if (entry.type === 'session_info' && typeof entry.name === 'string') title = entry.name
      if (entry.type === 'custom_message') {
        messages.push({ id: string(entry.id), role: 'custom', content: content(entry.content), timestamp: timestamp(entry.timestamp), raw: entry })
        continue
      }
      if (entry.type === 'compaction' || entry.type === 'branch_summary') {
        messages.push({ id: string(entry.id), role: String(entry.type), content: stringOrEmpty(entry.summary), timestamp: timestamp(entry.timestamp), raw: entry })
        continue
      }
      if (entry.type !== 'message') continue
      const message = object(entry.message)
      let text: string
      if (message.role === 'bashExecution') text = stringOrEmpty(message.command) + '\n' + stringOrEmpty(message.output)
      else if (message.role === 'branchSummary' || message.role === 'compactionSummary') text = stringOrEmpty(message.summary)
      else text = content(message.content)
      messages.push({ id: string(entry.id), role: string(message.role), content: text, timestamp: timestamp(entry.timestamp ?? message.timestamp), raw: entry })
    }
  } else if (kind === 'codex') {
    const meta = records.find(entry => entry.type === 'session_meta')
    if (!meta) throw new Error('unsupported Codex rollout format')
    id = string(object(meta.payload).id)
    for (const [index, entry] of records.entries()) {
      if (entry.type === 'session_meta' && object(entry.payload).id !== id) throw new Error('mixed native sessions')
      if (entry.type !== 'response_item') continue
      const payload = object(entry.payload)
      if (payload.type !== 'message') continue
      // Older rollouts omit message IDs. Source position is stable for append-only files.
      const messageId = typeof payload.id === 'string' && payload.id ? payload.id : `derived:${id}:${fileIdentity}:${index}`
      messages.push({ id: messageId, role: string(payload.role), content: content(payload.content), timestamp: timestamp(entry.timestamp), raw: entry })
    }
  } else {
    const first = records.find(entry => typeof entry.sessionId === 'string')
    if (!first) throw new Error('unsupported Claude transcript format')
    id = string(first.sessionId)
    for (const entry of records) {
      if (entry.sessionId !== undefined && entry.sessionId !== id) throw new Error('mixed native sessions')
      if (entry.type !== 'user' && entry.type !== 'assistant') continue
      const message = object(entry.message)
      messages.push({ id: string(entry.uuid), role: string(message.role), content: content(message.content), timestamp: timestamp(entry.timestamp), raw: entry })
    }
  }
  // Hash the preserved record representation; whitespace is not retained.
  const hash = createHash('sha256').update(JSON.stringify(records)).digest('hex')
  return { id: `${id}#file:${fileIdentity}`, title, messages, raw: { format: kind, nativeConversationId: id, sourceFile, recordsHash: hash, records } }
}
