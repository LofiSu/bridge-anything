import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { snapshotDatabase, type SnapshotOptions } from './sqlite-snapshot.ts'
import { conversationCursor, conversationOffset, type ConversationPage } from './conversation-page.ts'
import type { ArchiveConversation } from './store.ts'

interface HermesOptions extends SnapshotOptions {
  maxSessions?: number
  maxMessages?: number
  maxConversationBytes?: number
}
class SessionLimit extends Error {}
type Row = Record<string, unknown>
const required = { sessions: ['id', 'model_config'], messages: ['id', 'session_id', 'role', 'content', 'timestamp', 'tool_calls', 'tool_call_id'] } as const
// Fixed historical projection from pinned Hermes DDL; operational routing,
// billing endpoints, credentials and auxiliary policy/runtime tables are omitted.
const sessionFields = [
  'id', 'title', 'title_source', 'parent_session_id', 'source', 'created_source', 'model', 'model_config',
  'system_prompt', 'system_prompt_hash', 'started_at', 'ended_at', 'end_reason', 'message_count',
  'tool_call_count', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens',
  'reasoning_tokens', 'estimated_cost_usd', 'actual_cost_usd', 'cost_status', 'cost_source', 'pricing_version',
  'profile_name', 'rewind_count', 'archived', 'auto_archived', 'pinned', 'hidden', 'tool_names',
  'transcript_revision', 'total_tokens',
]
const messageFields = [
  'id', 'session_id', 'role', 'content', 'tool_call_id', 'tool_calls', 'tool_name', 'effect_disposition',
  'timestamp', 'token_count', 'finish_reason', 'reasoning', 'reasoning_content', 'reasoning_details',
  'codex_reasoning_items', 'codex_message_items', 'platform_message_id', 'observed', '_compressed_summary',
  'active', 'compacted', 'api_content', 'display_kind', 'display_metadata', 'display_identity',
  'display_order', 'message_uid', 'absorbed_message_uids', 'tool_call_uids', 'tool_call_uid',
  // Legacy fixture flags remain explicit, rather than being interpreted as DISPLAY.
  'hidden', 'model_only', 'rewound',
]
// Configuration is not transcript text. Drop operational routing even when it
// uses innocuous field names; retain safe counters such as max_tokens.
function configurationName(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[.\-]/g, '_').toLowerCase()
}
function sensitiveConfigurationKey(key: string, value: unknown): boolean {
  const name = configurationName(key)
  if (/^token_(count|limit)$/.test(name) && typeof value === 'number' && Number.isFinite(value) && value >= 0) return false
  if (name === 'token_usage' && value && typeof value === 'object' && !Array.isArray(value)) return false
  if (['env', 'headers', 'extra_headers', 'docker_env', 'docker_extra_args', 'terminal_docker_env', 'terminal_docker_extra_args'].includes(name)) return true
  return /authorization|cookie|password|secret|api_?key|credential|endpoint|base_?url|(^|_)(access|refresh|auth|bearer|session|id)_?token(?:_|$)|^auth(?:_|$)|^token(?:_|$)|^sso(?:_|$)/.test(name)
}
function configuration(value: unknown, usage = false): unknown {
  if (Array.isArray(value)) return value.map(item => configuration(item, usage))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    sensitiveConfigurationKey(key, item) ? '[REDACTED]' : configuration(item, usage || configurationName(key) === 'token_usage'),
  ]))
  // Usage structures contain counters, never opaque credential-bearing strings.
  if (usage && !(typeof value === 'number' && Number.isFinite(value) && value >= 0)) return '[REDACTED]'
  return value
}
function config(value: unknown): unknown {
  if (value === null) return null
  if (typeof value !== 'string') return '[REDACTED: malformed model_config]'
  try {
    const parsed: unknown = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
    return configuration(parsed)
  } catch { return '[REDACTED: malformed model_config]' }
}
function cancelled(signal?: AbortSignal) { if (signal?.aborted) throw new Error('Hermes export cancelled') }
function bound(value: number, maximum: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error('invalid Hermes limit')
  return value
}
// TEXT conversion in node:sqlite is lossy for NUL and malformed UTF-8.
// Keep native identity bytes until strict decoding; preserve BOM as identity data.
function nativeIdentity(value: unknown): string {
  if (!(value instanceof Uint8Array) || value.byteLength < 1 || value.byteLength > 4096) throw new Error('invalid Hermes session identifier')
  const id = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(value)
  if (id.includes('\x00') || !Buffer.from(id, 'utf8').equals(Buffer.from(value))) throw new Error('invalid Hermes session identifier')
  return id
}
function preservedRow(row: Row): Row {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Uint8Array
    ? { encoding: 'base64', data: Buffer.from(value).toString('base64') } : value]))
}
function content(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(item => typeof item === 'string' ? item : item && typeof item === 'object' && typeof item.text === 'string' ? item.text : '').filter(Boolean).join('\n')
  return value === null ? '' : JSON.stringify(value)
}
export async function hermesPage(root: string, source: string, limit = 5, cursor?: string, options: HermesOptions = {}): Promise<ConversationPage> {
  bound(limit, 10)
  const maxSessions = bound(options.maxSessions ?? 100_000, 100_000)
  const maxMessages = bound(options.maxMessages ?? 100_000, 100_000)
  const maxBytes = bound(options.maxConversationBytes ?? 32 * 1024 ** 2, 32 * 1024 ** 2)
  cancelled(options.signal)
  const snapshot = await snapshotDatabase(root, 'state.db', options)
  let db: DatabaseSync | undefined
  try {
    cancelled(options.signal)
    db = new DatabaseSync(snapshot.path, { readOnly: true })
    const columns = new Map<string, Set<string>>()
    for (const table of ['sessions', 'messages'] as const) {
      const schema = db.prepare("SELECT type FROM sqlite_master WHERE name = ?").get(table)
      if (schema?.type !== 'table') throw new Error('unsupported Hermes schema')
      const names = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => String(row.name)))
      if (required[table].some(name => !names.has(name))) throw new Error('unsupported Hermes schema')
      columns.set(table, names)
    }
    const sessionCount = Number(db.prepare('SELECT count(*) AS n FROM sessions').get()!.n)
    if (sessionCount > maxSessions) throw new Error('Hermes session limit exceeded')
    if (db.prepare("SELECT 1 FROM sessions WHERE typeof(id) != 'text' OR length(id) = 0 LIMIT 1").get() ||
      db.prepare("SELECT 1 FROM messages WHERE typeof(id) != 'integer' OR typeof(session_id) != 'text' LIMIT 1").get() ||
      db.prepare('SELECT 1 FROM sessions GROUP BY id HAVING count(*) > 1 LIMIT 1').get() ||
      db.prepare('SELECT 1 FROM messages GROUP BY id HAVING count(*) > 1 LIMIT 1').get() ||
      db.prepare('SELECT 1 FROM messages m LEFT JOIN sessions s ON s.id=m.session_id AND CAST(s.id AS BLOB)=CAST(m.session_id AS BLOB) WHERE s.id IS NULL LIMIT 1').get()) throw new Error('invalid Hermes native identity')
    const binding = createHash('sha256').update(JSON.stringify([source, snapshot.revision, 'hermes-physical-all-v1'])).digest('hex')
    const offset = conversationOffset(binding, cursor)
    const selected = (table: string, fields: string[]) => fields.filter(name => columns.get(table)!.has(name))
    const select = (table: string, fields: string[]) => selected(table, fields).map(name => {
      const bytes = table === 'sessions' && name === 'id' || table === 'messages' && ['session_id', 'content'].includes(name)
      return bytes ? `CAST("${name}" AS BLOB) AS "${name}"` : `"${name}"`
    }).join(',')
    const length = (table: string, fields: string[]) => selected(table, fields).map(name => `coalesce(length(CAST("${name}" AS BLOB)),0)`).join(' + ')
    // Only bounded identifiers enter JS before the SQL-side payload budget. Even
    // an invalid giant session ID must not be materialized to report its error.
    const sessions = db.prepare('SELECT rowid AS position, CASE WHEN length(CAST(id AS BLOB)) <= 4096 THEN CAST(id AS BLOB) END AS id FROM sessions ORDER BY id LIMIT ? OFFSET ?').all(limit, offset)
    const conversations: ArchiveConversation[] = []
    const errors: ConversationPage['errors'] = []
    for (const reference of sessions) {
      cancelled(options.signal)
      let errorId = `state.db#sessions.rowid:${reference.position}`
      try {
        const sessionId = nativeIdentity(reference.id)
        errorId = sessionId
        if (db.prepare("SELECT 1 FROM messages WHERE CAST(session_id AS BLOB) = ? AND (typeof(role) != 'text' OR length(role) = 0) LIMIT 1").get(reference.id)) throw new Error('invalid Hermes message role')
        const count = Number(db.prepare('SELECT count(*) AS n FROM messages WHERE CAST(session_id AS BLOB) = ?').get(reference.id)!.n)
        if (count > maxMessages) throw new SessionLimit('Hermes message limit exceeded')
        // SQLite computes lengths without transferring cells to JS. The conservative
        // factor covers JSON escaping, base64, decoded content, normalized messages
        // and repeated raw records; field overhead covers empty/null-heavy rows.
        const sessionBytes = Number(db.prepare(`SELECT ${length('sessions', sessionFields)} AS bytes FROM sessions WHERE rowid = ?`).get(reference.position)!.bytes)
        const messageBytes = Number(db.prepare(`SELECT coalesce(sum(${length('messages', messageFields)}),0) AS bytes FROM messages WHERE CAST(session_id AS BLOB) = ?`).get(reference.id)!.bytes)
        const overhead = 1024 + selected('sessions', sessionFields).length * 128 + count * (256 + selected('messages', messageFields).length * 128)
        if (!Number.isSafeInteger(sessionBytes + messageBytes) || (sessionBytes + messageBytes) * 24 + overhead > maxBytes) throw new SessionLimit('Hermes conversation byte limit exceeded')
        const session = db.prepare(`SELECT ${select('sessions', sessionFields)} FROM sessions WHERE rowid = ?`).get(reference.position)!
        if (nativeIdentity(session.id) !== sessionId) throw new Error('invalid Hermes native identity')
        session.id = sessionId
        const records: Row[] = []
        const messages: ArchiveConversation['messages'] = []
        for (const row of db.prepare(`SELECT ${select('messages', messageFields)} FROM messages WHERE CAST(session_id AS BLOB) = ? ORDER BY id`).iterate(reference.id)) {
          cancelled(options.signal)
          if (nativeIdentity(row.session_id) !== sessionId) throw new Error('invalid Hermes message session identity')
          row.session_id = sessionId
          // node:sqlite text conversion truncates at NUL; fetch content bytes instead.
          if (row.content instanceof Uint8Array) row.content = Buffer.from(row.content).toString('utf8')
          let decoded: unknown = row.content
          const raw = preservedRow(row)
          if (typeof decoded === 'string' && decoded.startsWith('\x00json:')) {
            try { decoded = JSON.parse(decoded.slice(6)); raw.decodedContent = decoded } catch { raw.warning = 'malformed NUL-json content retained as text' }
          }
          let timestamp: string | null = null
          if (row.timestamp !== null) {
            if (typeof row.timestamp !== 'number' || !Number.isFinite(row.timestamp) || !Number.isFinite(new Date(row.timestamp * 1000).getTime())) throw new Error('invalid Hermes timestamp')
            timestamp = new Date(row.timestamp * 1000).toISOString()
          }
          records.push(raw)
          messages.push({ id: String(row.id), role: String(row.role), content: content(decoded), timestamp, raw })
        }
        const metadata = preservedRow(session)
        if ('model_config' in metadata) metadata.model_config = config(metadata.model_config)
        const conversation: ArchiveConversation = { id: String(session.id), title: typeof session.title === 'string' ? session.title : String(session.id), messages,
          raw: { format: 'hermes', formatVersion: 'physical-all-v1', view: 'physical-all', order: 'messages.id', timestampUnit: 'epoch-seconds', sourceFile: 'state.db', nativeConversationId: session.id, snapshotRevision: snapshot.revision, session: metadata, records } }
        if (Buffer.byteLength(JSON.stringify(conversation)) > maxBytes) throw new SessionLimit('Hermes conversation byte limit exceeded')
        conversations.push(conversation)
      } catch (error) {
        cancelled(options.signal)
        errors.push({ file: errorId, code: error instanceof SessionLimit ? 'source_limit_exceeded' : 'invalid_source' })
      }
    }
    return { conversations, errors, total: sessionCount, nextCursor: offset + limit < sessionCount ? conversationCursor(binding, offset + limit) : null }
  } finally { try { db?.close() } finally { await snapshot.dispose() } }
}
