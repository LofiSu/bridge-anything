import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { snapshotDatabase, type SnapshotOptions } from './sqlite-snapshot.ts'
import { conversationCursor, conversationOffset, type ConversationPage } from './conversation-page.ts'
import { clean, type ArchiveConversation } from './store.ts'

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
  return key.trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[.\-]/g, '_').toLowerCase()
}
function sensitiveConfigurationKey(key: string, value: unknown): boolean {
  const name = configurationName(key)
  if (/^token_(count|limit)$/.test(name) && typeof value === 'number' && Number.isFinite(value) && value >= 0) return false
  if (name === 'token_usage' && value && typeof value === 'object' && !Array.isArray(value)) return false
  if (['access_token','refresh_token','agent_key','api_key','apikey','api_token','auth_token','authorization','bearer_token','client_secret','credential','credentials','id_token','oauth_token','private_key','secret_key','session_token','password','secret','token','tokens'].includes(name) || /_(?:api_key|api_token|access_token|auth_token|refresh_token|bearer_token|client_secret|id_token|oauth_token|private_key|session_token|secret_key|password|secret|token|key)$/.test(name)) return true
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
function preservedRow(row: Row, fields: string[]): { values: Row; raw: Row } {
  const values: Row = {}, raw: Row = {}, storageTypes: Row = {}
  for (const [index, key] of fields.entries()) {
    const value = row[key], type = row[`__storage_${index}`]
    storageTypes[key] = type
    if (value instanceof Uint8Array) {
      if (type === 'text') {
        try { values[key] = raw[key] = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(value) }
        catch {
          values[key] = new TextDecoder('utf-8', { ignoreBOM: true }).decode(value)
          raw[key] = { encoding: 'base64', data: Buffer.from(value).toString('base64'), storageType: 'text', warning: 'invalid UTF-8 TEXT' }
        }
      } else {
        values[key] = new TextDecoder('utf-8', { ignoreBOM: true }).decode(value)
        raw[key] = { encoding: 'base64', data: Buffer.from(value).toString('base64'), storageType: type }
      }
    } else values[key] = raw[key] = value
  }
  raw._storageTypes = storageTypes
  return { values, raw }
}
function content(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(item => typeof item === 'string' ? item : item && typeof item === 'object' && typeof item.text === 'string' ? item.text : '').filter(Boolean).join('\n')
  return value === null ? '' : JSON.stringify(value)
}
// Pinned native codecs only: strings returned by a JSON codec are never parsed again.
const jsonFields = new Set(['tool_calls', 'reasoning_details', 'codex_reasoning_items', 'codex_message_items', 'display_metadata', 'absorbed_message_uids', 'tool_call_uids'])
function structuredFields(data: { values: Row; raw: Row }): unknown {
  const { values, raw } = data
  const types = raw._storageTypes as Row
  const mark = (field: string, reason: string) => {
    const projections = (raw._fieldProjections ??= {}) as Row
    projections[field] = { originalBytesRetained: false, reason }
  }
  for (const field of ['content', ...jsonFields]) {
    if (!(field in raw) || raw[field] === null) continue
    const sentinel = field === 'content'
    // Binary/plain transcript content is intentionally outside the JSON boundary.
    const source = raw[field]
    if (sentinel && !(types[field] === 'text' && typeof values[field] === 'string' && values[field].startsWith('\0json:'))) continue
    try {
      if (types[field] !== 'text' || typeof source !== 'string') throw new Error()
      let decoded: unknown = JSON.parse(sentinel ? source.slice(6) : source)
      if (field === 'display_metadata') {
        if (typeof decoded === 'string') decoded = JSON.parse(decoded)
        if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error()
      }
      if (field === 'absorbed_message_uids' && !(Array.isArray(decoded) && decoded.every(id => typeof id === 'string' && id.length > 0))) throw new Error()
      if (field === 'tool_call_uids' && !(decoded && typeof decoded === 'object' && !Array.isArray(decoded) && Object.entries(decoded).every(([key,id]) => key.length > 0 && (typeof id === 'string' ? id.length > 0 : Array.isArray(id) && id.length > 0 && id.every(value => typeof value === 'string' && value.length > 0))))) throw new Error()
      const filtered = clean(decoded)
      if (JSON.stringify(filtered) !== JSON.stringify(decoded)) {
        raw[field] = (sentinel ? '\0json:' : '') + JSON.stringify(filtered)
        mark(field, 'credential-named structured fields filtered')
      }
      if (sentinel) { values.content = filtered; raw.decodedContent = filtered }
    } catch {
      const placeholder = `[REDACTED: malformed ${field}]`
      raw[field] = placeholder
      mark(field, 'malformed native structured encoding')
      if (sentinel) values.content = placeholder
    }
  }
  return values.content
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
    if (db.prepare("SELECT 1 FROM messages WHERE typeof(id) != 'integer' OR typeof(session_id) != 'text' LIMIT 1").get() ||
      db.prepare('SELECT 1 FROM sessions GROUP BY id HAVING count(*) > 1 LIMIT 1').get() ||
      db.prepare('SELECT 1 FROM messages GROUP BY id HAVING count(*) > 1 LIMIT 1').get() ||
      db.prepare('SELECT 1 FROM messages m LEFT JOIN sessions s ON s.id=m.session_id AND CAST(s.id AS BLOB)=CAST(m.session_id AS BLOB) WHERE s.id IS NULL LIMIT 1').get()) throw new Error('invalid Hermes native identity')
    const binding = createHash('sha256').update(JSON.stringify([source, snapshot.revision, 'hermes-physical-all-v1'])).digest('hex')
    const offset = conversationOffset(binding, cursor)
    const selected = (table: string, fields: string[]) => fields.filter(name => columns.get(table)!.has(name))
    const select = (table: string, fields: string[]) => selected(table, fields).map((name, index) =>
      `CASE WHEN typeof("${name}") = 'text' THEN CAST("${name}" AS BLOB) ELSE "${name}" END AS "${name}", typeof("${name}") AS __storage_${index}`
    ).join(',')
    const length = (table: string, fields: string[]) => selected(table, fields).map(name => `coalesce(length(CAST("${name}" AS BLOB)),0)`).join(' + ')
    // Only bounded identifiers enter JS before the SQL-side payload budget. Even
    // an invalid giant session ID must not be materialized to report its error.
    const sessions = db.prepare('SELECT rowid AS position, typeof(id) AS storageType, CASE WHEN length(CAST(id AS BLOB)) <= 4096 THEN CAST(id AS BLOB) END AS id FROM sessions ORDER BY id LIMIT ? OFFSET ?').all(limit, offset)
    const conversations: ArchiveConversation[] = []
    const errors: ConversationPage['errors'] = []
    for (const reference of sessions) {
      cancelled(options.signal)
      let errorId = `state.db#sessions.rowid:${reference.position}`
      try {
        if (reference.storageType !== 'text') throw new Error('invalid Hermes session identifier')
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
        const sessionData = preservedRow(session, selected('sessions', sessionFields))
        const records: Row[] = []
        const messages: ArchiveConversation['messages'] = []
        for (const row of db.prepare(`SELECT ${select('messages', messageFields)} FROM messages WHERE CAST(session_id AS BLOB) = ? ORDER BY id`).iterate(reference.id)) {
          cancelled(options.signal)
          if (nativeIdentity(row.session_id) !== sessionId) throw new Error('invalid Hermes message session identity')
          const messageData = preservedRow(row, selected('messages', messageFields))
          const decoded = structuredFields(messageData)
          const raw = messageData.raw
          let timestamp: string | null = null
          if (row.timestamp !== null) {
            if (typeof row.timestamp !== 'number' || !Number.isFinite(row.timestamp) || !Number.isFinite(new Date(row.timestamp * 1000).getTime())) throw new Error('invalid Hermes timestamp')
            timestamp = new Date(row.timestamp * 1000).toISOString()
          }
          records.push(raw)
          messages.push({ id: String(row.id), role: String(messageData.values.role), content: content(decoded), timestamp, raw })
        }
        const metadata = sessionData.raw
        // Configuration is a credential boundary: never retain opaque bytes here.
        if ('model_config' in metadata) metadata.model_config = config(metadata.model_config)
        const conversation: ArchiveConversation = { id: sessionId, title: typeof sessionData.values.title === 'string' ? sessionData.values.title : sessionId, messages,
          raw: { format: 'hermes', formatVersion: 'physical-all-v1', view: 'physical-all', order: 'messages.id', timestampUnit: 'epoch-seconds', sourceFile: 'state.db', nativeConversationId: sessionId, snapshotRevision: snapshot.revision, session: metadata, records } }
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
