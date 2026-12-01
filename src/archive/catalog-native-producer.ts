import { createHash } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { nativeFiles, readNative, type NativeFile } from './native.ts'
import { parseJsonStream } from './json-stream.ts'
import { ChunkStoreError, type ArchiveChunkStore, type ChunkScope } from './chunk-store.ts'
import type { RecordInput } from './catalog-types.ts'
import type { ArchiveConversation } from './store.ts'

// The existing Pi reader is bounded by this tighter per-file gate. It produces
// normalized JSON records; source byte fidelity is tracked as future work.
const maxFileBytes = 1024 * 1024
const maxInventoryBytes = 64 * 1024 * 1024
const maxFiles = 256
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')

function fileDigest(root: string, file: NativeFile, requireUtf8 = false): string {
  const base = realpathSync(root), name = relative(base, resolve(file.path))
  if (!name || name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) throw new Error('unsafe v2 source path')
  let path = base
  for (const part of name.split(sep)) {
    path = join(path, part)
    if (lstatSync(path).isSymbolicLink()) throw new Error('unsafe v2 source link')
  }
  const named = lstatSync(path)
  if (!named.isFile()) throw new Error('unsafe v2 source file')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = fstatSync(fd)
    if (!before.isFile() || before.dev !== named.dev || before.ino !== named.ino || before.size > maxFileBytes || before.size !== file.size) throw new Error('source file exceeds v2 Pi limit or changed')
    const bytes = readFileSync(fd)
    const after = fstatSync(fd)
    const final = lstatSync(path)
    if (bytes.length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || final.dev !== before.dev || final.ino !== before.ino) throw new Error('source changed during inventory')
    // The legacy reader uses Node's replacement decoder. Reject malformed
    // bytes before it can project a durable, apparently valid v2 record.
    if (requireUtf8) new TextDecoder('utf-8', { fatal:true }).decode(bytes)
    return hash(bytes)
  } finally { closeSync(fd) }
}
export type PiInventory = { files: readonly NativeFile[]; digests: readonly string[]; fingerprint: string }
export function piInventory(root: string): PiInventory {
  const files = nativeFiles(root, 'pi')
  if (files.length > maxFiles || files.some(file => file.size > maxFileBytes || file.relative.length > 4096) ||
      files.reduce((sum, file) => sum + file.size, 0) > maxInventoryBytes) throw new Error('v2 Pi source exceeds bounded inventory')
  const digests = files.map(file => fileDigest(root, file))
  return { files, digests, fingerprint: hash(JSON.stringify(files.map((file, i) => [file.relative, digests[i]]))) }
}
function validConversation(value: ArchiveConversation): boolean {
  const valid = (s: unknown, max: number, empty = false) => typeof s === 'string' && (empty || s.length > 0) && s.length <= max && !s.includes('\0') && Buffer.from(s).toString() === s
  if (!valid(value.id, 4096) || !valid(value.title, 4096, true) || value.messages.length > 512) return false
  const ids = new Set<string>()
  for (const message of value.messages) {
    if (!valid(message.id, 4096) || ids.has(message.id) || !valid(message.role, 256) ||
        !valid(message.timestamp, 256, true) && message.timestamp !== null || typeof message.content !== 'string') return false
    ids.add(message.id)
  }
  return true
}
async function* textChunks(value: string): AsyncGenerator<string> {
  for (let offset = 0; offset < value.length; offset += 16384) yield value.slice(offset, offset + 16384)
}
async function* rawBytes(value: unknown): AsyncGenerator<Uint8Array> {
  const bytes = Buffer.from(JSON.stringify(value))
  for (let offset = 0; offset < bytes.length; offset += 65536) yield bytes.subarray(offset, offset + 65536)
}
async function raw(chunks: ArchiveChunkStore, scope: ChunkScope, value: unknown, signal?: AbortSignal): Promise<string> {
  return (await chunks.putRaw(scope, parseJsonStream(rawBytes(value), { signal }), { signal })).id
}
export async function* piRecords(
  root: string, inventory: PiInventory, start: number, end: number, scope: ChunkScope,
  chunks: ArchiveChunkStore, signal?: AbortSignal,
): AsyncGenerator<RecordInput> {
  for (let i = start; i < end; i++) {
    signal?.throwIfAborted()
    const file = inventory.files[i]!
    let conversation: ArchiveConversation
    try {
      if (fileDigest(root, file, true) !== inventory.digests[i]) throw new Error('source changed')
      conversation = readNative(root, file.path, 'pi')
      if (!validConversation(conversation) || fileDigest(root, file, true) !== inventory.digests[i]) throw new Error('invalid source')
    } catch {
      yield { type: 'failure', code: 'invalid_pi_source', record: file.relative }
      if (i + 1 === inventory.files.length) yield { type: 'missing', capability: 'attachments', code: 'pi_attachments_unavailable' }
      yield { type: 'checkpoint', position: String(i + 1), sourceFingerprint: inventory.fingerprint, inventoryComplete: i + 1 === inventory.files.length }
      continue
    }
    let conversationRaw: string, sealed: {content:string;raw:string}[]
    try {
      // Seal the bounded file before staging any metadata from it. Invalid raw
      // structures therefore become one recoverable file failure at checkpoint.
      conversationRaw = await raw(chunks, scope, conversation.raw, signal)
      sealed = []
      for (const message of conversation.messages) {
        signal?.throwIfAborted()
        sealed.push({content:(await chunks.putText(scope, textChunks(message.content), { signal })).id,
          raw:await raw(chunks, scope, message.raw, signal)})
      }
    } catch (error) {
      if (!(error instanceof ChunkStoreError) || !['invalid_json','invalid_input','budget_exceeded'].includes(error.code)) throw error
      yield { type:'failure', code:'invalid_pi_raw', record:file.relative }
      if (i + 1 === inventory.files.length) yield { type:'missing', capability:'attachments', code:'pi_attachments_unavailable' }
      yield { type:'checkpoint', position:String(i + 1), sourceFingerprint:inventory.fingerprint, inventoryComplete:i + 1 === inventory.files.length }
      continue
    }
    yield { type: 'conversation', id: conversation.id, title: conversation.title, raw: conversationRaw }
    for (const [index, message] of conversation.messages.entries()) {
      yield { type: 'message', conversation: conversation.id, id: message.id, role: message.role,
        timestamp: message.timestamp ?? null, content:sealed[index]!.content, raw:sealed[index]!.raw }
    }
    yield { type: 'conversation-end', id: conversation.id, semantics: 'snapshot-retain' }
    if (i + 1 === inventory.files.length) yield { type: 'missing', capability: 'attachments', code: 'pi_attachments_unavailable' }
    yield { type: 'checkpoint', position: String(i + 1), sourceFingerprint: inventory.fingerprint, inventoryComplete: i + 1 === inventory.files.length }
  }
  if (inventory.files.length === 0 && start === 0) {
    yield { type: 'missing', capability: 'attachments', code: 'pi_attachments_unavailable' }
    yield { type: 'checkpoint', position: 'done', sourceFingerprint: inventory.fingerprint, inventoryComplete: true }
  }
}
