import {createHash} from 'node:crypto'
import {constants, type Stats} from 'node:fs'
import {lstat, open, opendir} from 'node:fs/promises'
import {isAbsolute, join, parse, resolve, sep} from 'node:path'
import {readCopilotJournal, type CopilotEvent} from './copilot-journal.ts'
import {parseJsonStream} from './json-stream.ts'
import {clean} from './credential-fields.ts'
import type {ArchiveChunkStore, ChunkScope} from './chunk-store.ts'
import type {CatalogAttachmentStore} from './catalog-attachments.ts'
import type {ExistingAttachment, RecordInput} from './catalog-types.ts'

const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')
const identity = (stat: Stats) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
const safeName = /^[A-Za-z0-9_-]{1,256}$/
const maxSegment = 32 * 1024 * 1024
const maxMedia = 8 * 1024 * 1024
type File = {name: string; identity: string; size: number}
type Session = {id: string; identity: string; files: File[]}
export const copilotAdapterVersion = 'copilot-cli-journal-06209c9-2'
class SourceError extends Error {
  constructor() {super('Copilot source changed, unavailable or unsafe')}
}
async function directory(path: string) {
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o022 ||
      typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new SourceError()
  return identity(stat)
}
async function rootPath(configured: string) {
  const root = resolve(configured)
  let current = parse(root).root
  for (const part of root.slice(current.length).split(sep).filter(Boolean)) {
    const parent = await lstat(current)
    if (typeof process.getuid === 'function' && parent.uid !== 0 && parent.uid !== process.getuid() ||
        parent.mode & 0o022 && !(parent.uid === 0 && parent.mode & 0o1000)) throw new SourceError()
    current = join(current, part)
    const child = await lstat(current)
    if (!child.isDirectory() || child.isSymbolicLink()) throw new SourceError()
  }
  await directory(root)
  return root
}
export async function copilotInventory(configured: string, workspace: string, signal?: AbortSignal) {
  try {return await scanInventory(configured, workspace, signal)} catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && 'code' in error) throw new SourceError()
    throw error
  }
}
async function scanInventory(configured: string, workspace: string, signal?: AbortSignal) {
  if (!isAbsolute(workspace) || workspace.includes('\0')) throw new Error('invalid Copilot workspace')
  const root = await rootPath(configured), rootIdentity = await directory(root)
  const sessions: Session[] = []
  const entries = await opendir(root)
  let visited = 0, totalBytes = 0
  try {
    for (let entry = await entries.read(); entry; entry = await entries.read()) {
      signal?.throwIfAborted()
      if (++visited > 8192) throw new Error('Copilot inventory entry limit')
      if (!safeName.test(entry.name) || !entry.isDirectory()) continue
      const path = join(root, entry.name), sessionIdentity = await directory(path)
      const children = await opendir(path), files: File[] = []
      try {
        for (let child = await children.read(); child; child = await children.read()) {
          signal?.throwIfAborted()
          if (++visited > 8192) throw new Error('Copilot inventory entry limit')
          if (!/^events(?:\.[1-9][0-9]{0,15})?\.jsonl$/.test(child.name)) continue
          const stat = await lstat(join(path, child.name))
          if (!stat.isFile() || stat.nlink !== 1 ||
              typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new SourceError()
          files.push({name: child.name, identity: identity(stat), size: stat.size})
          totalBytes += stat.size
          if (totalBytes > 128 * 1024 * 1024) throw new Error('Copilot inventory byte limit')
        }
      } finally {await children.close()}
      if (await directory(path) !== sessionIdentity) throw new SourceError()
      if (files.length) {
        if (sessions.length >= 512) throw new Error('Copilot session limit')
        files.sort((a, b) => a.name.localeCompare(b.name))
        sessions.push({id: entry.name, identity: sessionIdentity, files})
      }
    }
  } finally {await entries.close()}
  if (await directory(root) !== rootIdentity) throw new SourceError()
  sessions.sort((a, b) => a.id.localeCompare(b.id))
  return {root, workspace: resolve(workspace), sessions,
    fingerprint: hash(JSON.stringify([root, resolve(workspace), rootIdentity, sessions]))}
}
type Inventory = Awaited<ReturnType<typeof copilotInventory>>
async function read(inventory: Inventory, session: Session, name: string, signal?: AbortSignal) {
  const file = session.files.find(item => item.name === name)
  if (!file) return undefined
  if (file.size > maxSegment) throw new Error('Copilot segment byte limit')
  try {
    await rootPath(inventory.root)
    const rootId = await directory(inventory.root), parent = join(inventory.root, session.id)
    if (await directory(parent) !== session.identity) throw new SourceError()
    const path = join(parent, name), before = await lstat(path)
    if (!before.isFile() || before.nlink !== 1 || identity(before) !== file.identity ||
        typeof process.getuid === 'function' && before.uid !== process.getuid()) throw new SourceError()
    const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const opened = await fd.stat()
      if (identity(opened) !== file.identity) throw new SourceError()
      const data = Buffer.alloc(opened.size)
      for (let at = 0; at < data.length;) {
        signal?.throwIfAborted()
        const {bytesRead} = await fd.read(data, at, Math.min(65536, data.length - at), at)
        if (!bytesRead) throw new SourceError()
        at += bytesRead
      }
      if (identity(await fd.stat()) !== file.identity || identity(await lstat(path)) !== file.identity ||
          await directory(parent) !== session.identity || await directory(inventory.root) !== rootId) throw new SourceError()
      return data
    } finally {await fd.close()}
  } catch {signal?.throwIfAborted(); throw new SourceError()}
}
async function* bytes(data: Buffer) {
  for (let at = 0; at < data.length; at += 65536) yield data.subarray(at, at + 65536)
}
async function* text(data: string) {
  for (let at = 0; at < data.length; at += 16384) yield data.slice(at, at + 16384)
}
function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function inline(value: Record<string, unknown>) {
  if (typeof value.data !== 'string' || value.data.length > Math.ceil(maxMedia / 3) * 4 ||
      typeof value.mimeType !== 'string' || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(value.mimeType) || value.mimeType.length > 128) return undefined
  const data = Buffer.from(value.data, 'base64')
  if (data.length > maxMedia || data.toString('base64') !== value.data) return undefined
  if (value.byteLength !== undefined && value.byteLength !== data.length) return undefined
  if (value.assetId !== undefined && value.assetId !== 'sha256:' + hash(data)) return undefined
  return data
}
function body(event: CopilotEvent) {
  if (typeof event.data.content === 'string') return event.data.content
  if (event.type === 'tool.execution_complete') {
    const result = object(event.data.result)
    return typeof result?.detailedContent === 'string' ? result.detailedContent :
      typeof result?.content === 'string' ? result.content : JSON.stringify(clean(event.data))
  }
  return event.type === 'tool.execution_start' ? JSON.stringify(clean(event.data)) : ''
}

export async function* copilotRecords(inventory: Inventory, start: number, end: number,
  scope: ChunkScope, chunks: ArchiveChunkStore, attachments: CatalogAttachmentStore,
  signal?: AbortSignal): AsyncGenerator<RecordInput> {
  for (let index = start; index < end; index++) {
    signal?.throwIfAborted()
    const session = inventory.sessions[index]!
    const checkpoint: RecordInput = {type: 'checkpoint', position: String(index + 1),
      sourceFingerprint: inventory.fingerprint, inventoryComplete: index + 1 === inventory.sessions.length}
    let journal: Awaited<ReturnType<typeof readCopilotJournal>>
    try {
      journal = await readCopilotJournal(session.id, inventory.workspace,
        name => read(inventory, session, name, signal), signal)
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof SourceError) throw error
      // No source names or parsed data are exposed before workspace binding.
      if (!(error instanceof Error && error.message === 'Copilot workspace mismatch')) {
        yield {type: 'failure', code: 'invalid_copilot_journal', record: ''}
      }
      yield checkpoint
      continue
    }
    const conversation = hash(session.id)
    async function* physicalHistory() {
      yield Buffer.from('{"sessionId":' + JSON.stringify(session.id) + ',"events":[')
      for (const [index, record] of journal.physical.entries()) {
        yield Buffer.from((index ? ',' : '') + '{"file":' + JSON.stringify(record.file) +
          ',"line":' + record.line + ',"active":' + record.active + ',"event":')
        yield* bytes(Buffer.from(record.raw))
        yield Buffer.from('}')
      }
      yield Buffer.from(']}')
    }
    const conversationRaw = await chunks.putRaw(scope, parseJsonStream(physicalHistory(), {signal}), {signal})
    yield {type: 'conversation', id: conversation, title: session.id, raw: conversationRaw.id}
    const assets = new Map<string, Record<string, unknown>>()
    for (const {event} of journal.events) {
      if (event.type === 'session.binary_asset' && typeof event.data.assetId === 'string') assets.set(event.data.assetId, event.data)
    }
    const decodedAssets = new Map<string, {data: Buffer; sha256: string} | null>()
    let decodedBytes = 0
    let missingMedia = false
    for (const record of journal.events) {
      if (!record.active) continue
      const {event} = record
      const toolResult = object(event.data.result)
      const descriptors: ExistingAttachment[] = [], seen = new Set<string>()
      const references: unknown[] = []
      const appendReferences = (values: unknown, toolContents = false) => {
        if (!Array.isArray(values)) return
        for (const value of values) {
          signal?.throwIfAborted()
          if (references.length >= 1024) {missingMedia = true; break}
          if (toolContents) {
            const type = object(value)?.type
            if (type === 'text' || type === 'shell_exit') continue
          }
          references.push(value)
        }
      }
      appendReferences(event.data.attachments)
      if (event.type === 'tool.execution_complete') {
        appendReferences(toolResult?.binaryResultsForLlm)
        appendReferences(toolResult?.contents, true)
      }
      for (const [referenceIndex, reference] of references.entries()) {
        signal?.throwIfAborted()
        if (referenceIndex >= 1024) {missingMedia = true; break}
        const item = object(reference)
        const nativeFileAsset = item?.type === 'file' && typeof item.assetId === 'string'
        if (!item || !nativeFileAsset && !['blob', 'image', 'audio', 'resource'].includes(String(item.type)) || item.omittedReason !== undefined) {missingMedia = true; continue}
        const assetId = typeof item.assetId === 'string' ? item.assetId : undefined
        const asset = assetId ? assets.get(assetId) : item
        let decoded = assetId ? decodedAssets.get(assetId) : undefined
        if (decoded === undefined) {
          // Charge the maximum decoded size before decoding attacker-controlled
          // references. Repeated content-addressed references reuse verification.
          const estimate = asset && typeof asset.data === 'string' ? Math.ceil(asset.data.length / 4) * 3 : 0
          if (estimate > maxMedia + 2 || decodedBytes + estimate > 64 * 1024 * 1024) {missingMedia = true; continue}
          decodedBytes += estimate
          const data = asset && inline(asset)
          decoded = data ? {data, sha256: hash(data)} : null
          if (assetId) decodedAssets.set(assetId, decoded)
        }
        const data = decoded?.data
        if (!data || item.byteLength !== undefined && item.byteLength !== data.length ||
            item.mimeType !== asset?.mimeType) {missingMedia = true; continue}
        const sha256 = decoded!.sha256
        if (seen.has(sha256)) continue
        if (descriptors.length >= 128) {missingMedia = true; continue}
        seen.add(sha256)
        const descriptor = {id: event.id + '-' + sha256, fileName: 'inline-' + descriptors.length + '.bin', sha256, size: data.length}
        await attachments.put(scope, descriptor, bytes(data), signal)
        descriptors.push(descriptor)
      }
      const raw = await chunks.putRaw(scope, parseJsonStream(bytes(Buffer.from(record.raw)), {signal}), {signal})
      const content = await chunks.putText(scope, text(body(event)), {signal})
      const role = event.type === 'user.message' ? 'user' : event.type === 'assistant.message' ? 'assistant' :
        event.type.startsWith('tool.') ? 'tool' : 'system'
      yield {type: 'message', conversation, id: event.id, role, timestamp: event.timestamp,
        raw: raw.id, content: content.id, attachments: descriptors}
    }
    if (journal.missingHistory) yield {type: 'missing', capability: 'history', code: 'copilot_predecessor_history_unavailable'}
    if (missingMedia) yield {type: 'missing', capability: 'attachments', code: 'copilot_media_unavailable'}
    yield {type: 'conversation-end', id: conversation, semantics: 'snapshot-retain'}
    yield checkpoint
  }
  if (!inventory.sessions.length) yield {type: 'checkpoint', position: '0', sourceFingerprint: inventory.fingerprint, inventoryComplete: true}
}
