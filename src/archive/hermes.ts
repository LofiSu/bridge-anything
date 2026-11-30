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
function configuration(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(configuration)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    /authorization|cookie|password|secret|api.?key|credential|endpoint|base.?url|(^|_)(?:access|refresh|auth|bearer|session|id)?_?token$|^token$|^sso/i.test(key) ? '[REDACTED]' : configuration(item),
  ]))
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
    if (db.prepare("SELECT id FROM sessions WHERE typeof(id) != 'text' OR length(id) = 0 LIMIT 1").get() ||
      db.prepare("SELECT id FROM messages WHERE typeof(id) != 'integer' OR typeof(session_id) != 'text' OR typeof(role) != 'text' OR length(role) = 0 LIMIT 1").get() ||
      db.prepare('SELECT id FROM sessions GROUP BY id HAVING count(*) > 1 LIMIT 1').get() ||
      db.prepare('SELECT id FROM messages GROUP BY id HAVING count(*) > 1 LIMIT 1').get() ||
      db.prepare('SELECT m.id FROM messages m LEFT JOIN sessions s ON s.id=m.session_id WHERE s.id IS NULL LIMIT 1').get()) throw new Error('invalid Hermes native identity')
    const binding = createHash('sha256').update(JSON.stringify([source, snapshot.revision, 'hermes-physical-all-v1'])).digest('hex')
    const offset = conversationOffset(binding, cursor)
    const select = (table: string, fields: string[]) => fields.filter(name => columns.get(table)!.has(name)).map(name => table === 'messages' && name === 'content' ? 'CAST(content AS BLOB) AS content' : `"${name}"`).join(',')
    const sessions = db.prepare(`SELECT ${select('sessions', sessionFields)} FROM sessions ORDER BY id LIMIT ? OFFSET ?`).all(limit, offset)
    const conversations: ArchiveConversation[] = []
    for (const session of sessions) {
      cancelled(options.signal)
      const count = Number(db.prepare('SELECT count(*) AS n FROM messages WHERE session_id = ?').get(session.id)!.n)
      if (count > maxMessages) throw new Error('Hermes message limit exceeded')
      const records: Row[] = []
      const messages: ArchiveConversation['messages'] = []
      let bytes = Buffer.byteLength(JSON.stringify(session))
      if (bytes > maxBytes) throw new Error('Hermes conversation byte limit exceeded')
      for (const row of db.prepare(`SELECT ${select('messages', messageFields)} FROM messages WHERE session_id = ? ORDER BY id`).iterate(session.id)) {
        cancelled(options.signal)
        bytes += Buffer.byteLength(JSON.stringify(row))
        if (bytes > maxBytes) throw new Error('Hermes conversation byte limit exceeded')
        // node:sqlite text conversion truncates at NUL; fetch content bytes instead.
        if (row.content instanceof Uint8Array) row.content = Buffer.from(row.content).toString('utf8')
        let decoded: unknown = row.content
        const raw: Row = { ...row }
        if (row.display_identity instanceof Uint8Array) raw.display_identity = { encoding: 'base64', data: Buffer.from(row.display_identity).toString('base64') }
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
      const metadata: Row = { ...session }
      if ('model_config' in metadata) metadata.model_config = config(metadata.model_config)
      conversations.push({ id: String(session.id), title: typeof session.title === 'string' ? session.title : String(session.id), messages,
        raw: { format: 'hermes', formatVersion: 'physical-all-v1', view: 'physical-all', order: 'messages.id', timestampUnit: 'epoch-seconds', sourceFile: 'state.db', nativeConversationId: session.id, snapshotRevision: snapshot.revision, session: metadata, records } })
    }
    return { conversations, total: sessionCount, nextCursor: offset + limit < sessionCount ? conversationCursor(binding, offset + limit) : null }
  } finally { try { db?.close() } finally { await snapshot.dispose() } }
}
