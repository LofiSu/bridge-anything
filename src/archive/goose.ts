import { createHash } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { snapshotDatabase, type SnapshotOptions } from './sqlite-snapshot.ts'
import { conversationCursor, conversationOffset, type ConversationPage } from './conversation-page.ts'
import { clean, type ArchiveConversation } from './store.ts'
import { configuration } from './configuration.ts'

export type GooseFormat = 'sqlite' | 'session-json' | 'legacy-jsonl'
type Row = Record<string, unknown>
const maxBytes = 32 * 1024 ** 2
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const byteDigest = (value: Uint8Array) => createHash('sha256').update(value).digest('hex')
class SourceLimit extends Error {}
function cancelled(signal?: AbortSignal) { if (signal?.aborted) throw new Error('Goose export cancelled') }
function object(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid Goose object')
  return value as Row
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.includes('\0') || Buffer.byteLength(value) > 4096 || Buffer.from(value).toString('utf8') !== value) throw new Error('invalid Goose identity')
  return value
}
function strictText(value: unknown): string {
  if (!(value instanceof Uint8Array)) throw new Error('invalid Goose TEXT storage')
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(value)
  if (!Buffer.from(text).equals(Buffer.from(value))) throw new Error('invalid Goose UTF8')
  return text
}
// Reject symlink ancestors as well as the explicitly selected directory.
function safeRoot(root: string): string {
  const path = resolve(root)
  let current = parse(path).root
  for (const part of path.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, part)
    const stat = lstatSync(current)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('unsafe Goose source root')
  }
  return realpathSync(path)
}
const identity = (stat: NonNullable<ReturnType<typeof lstatSync>>) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
interface File { path: string; relative: string; identity: string; size: number }
function inventory(base: string, format: GooseFormat): File[] {
  const files: File[] = []
  let visited = 0
  function walk(path: string, depth: number) {
    if (depth > 16) throw new SourceLimit('Goose inventory depth exceeded')
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (++visited > 100_000) throw new SourceLimit('Goose inventory limit exceeded')
      const child = join(path, entry.name), stat = lstatSync(child)
      if (stat.isSymbolicLink()) throw new Error('unsafe Goose source link')
      if (stat.isDirectory()) walk(child, depth + 1)
      else if (!stat.isFile()) throw new Error('unsafe Goose source artifact')
      else if (entry.name.endsWith(format === 'session-json' ? '.json' : '.jsonl')) files.push({ path: child, relative: relative(base, child).split(sep).join('/'), identity: identity(stat), size: stat.size })
    }
  }
  walk(base, 0)
  return files.sort((a,b) => a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0)
}
function readBytes(base: string, file: File): Buffer {
  safeRoot(base)
  safeRoot(parse(file.path).dir)
  const fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = fstatSync(fd)
    if (!before.isFile() || identity(before) !== file.identity || identity(lstatSync(file.path)) !== file.identity) throw new Error('Goose source changed')
    if (before.size > maxBytes) throw new SourceLimit('Goose file limit exceeded')
    const bytes = Buffer.alloc(before.size)
    let offset = 0
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (!count) throw new Error('Goose source changed')
      offset += count
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, offset)) throw new Error('Goose source changed')
    if (identity(fstatSync(fd)) !== file.identity || identity(lstatSync(file.path)) !== file.identity) throw new Error('Goose source changed')
    return bytes
  } finally { closeSync(fd) }
}
function read(base: string, file: File): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readBytes(base,file))
}
const configFields = new Set(['extension_data', 'recipe', 'user_recipe_values', 'model_config', 'container'])
function sessionMetadata(session: Row): Row {
  const result: Row = {}
  for (const [key,value] of Object.entries(session)) {
    if (key === 'conversation') continue
    result[key] = configFields.has(key) ? (value === null || (value && typeof value === 'object' && !Array.isArray(value)) ? configuration(value) : '[REDACTED: malformed native configuration]') : value
  }
  return clean(result) as Row
}
function text(parts: unknown[]): string {
  return parts.map(part => {
    const item = object(part)
    if (item.type === 'text') {
      if (typeof item.text !== 'string') throw new Error('invalid Goose text')
      return item.text
    }
    if (item.type === 'toolRequest' || item.type === 'toolResponse') {
      const envelope = item.type === 'toolRequest' ? item.toolCall : item.toolResult
      return JSON.stringify(clean(envelope ?? null))
    }
    return ''
  }).filter(Boolean).join('\n')
}
function conversation(session: Row, records: Row[], sourceFile: string, format: GooseFormat, revision: string): ArchiveConversation {
  if (records.length > 100_000) throw new SourceLimit('Goose record limit exceeded')
  const nativeId = identifier(session.id)
  const id = format === 'sqlite' ? nativeId : `${nativeId}#file:${digest(sourceFile)}`
  const safeRecords = clean(records) as Row[]
  const counts = new Map<string, number>()
  for (const row of safeRecords) if (row.id !== undefined && row.id !== null) { const value = identifier(row.id); counts.set(value, (counts.get(value) ?? 0) + 1) }
  const occurrences = new Map<string,number>(), used = new Set<string>(counts.keys())
  const messages = safeRecords.map(row => {
    const role = identifier(row.role)
    if (role.length > 256) throw new Error('invalid Goose role')
    if (!Array.isArray(row.content) || !Number.isSafeInteger(row.created)) throw new Error('invalid Goose message')
    if (row.metadata !== undefined && row.metadata !== null) object(row.metadata)
    const original = row.id === undefined || row.id === null ? null : identifier(row.id)
    const nativeValue = { ...row }; delete nativeValue._sqliteRowId; delete nativeValue._sqlite
    const key = original === null ? `missing:${digest(nativeValue)}` : `duplicate:${digest(original)}`
    const occurrence = (occurrences.get(key) ?? 0) + 1; occurrences.set(key, occurrence)
    let messageId = original
    if (original === null || counts.get(original)! > 1) {
      messageId = `derived:goose:${key}:${occurrence}`
      while (used.has(messageId)) messageId = `derived:${messageId}`
      used.add(messageId)
    }
    const created = row.created as number
    const date = new Date(created * 1000)
    if (!Number.isFinite(date.getTime())) throw new Error('invalid Goose timestamp')
    const content = text(row.content)
    if (content.length > 1_048_576) throw new SourceLimit('Goose normalized message limit exceeded')
    return { id: messageId!, role, content, timestamp: date.toISOString(), raw: { ...row, _identity: { nativeMessageId: original, derived: messageId !== original, ...(messageId !== original ? { occurrence, basis: original === null ? 'sanitized-native-value-digest' : 'duplicate-native-id' } : {}) } } }
  })
  const result: ArchiveConversation = { id, title: typeof session.name === 'string' ? session.name : typeof session.description === 'string' ? session.description : nativeId, messages, raw: {
    format: 'goose', nativeFormat: format, nativeConversationId: nativeId, sourceFile, snapshotRevision: revision,
    order: format === 'sqlite' ? 'messages.created_timestamp,messages.id' : 'native-array-or-line-order', timestampUnit: 'epoch-seconds',
    session: sessionMetadata(session), records: messages.map(message => message.raw), originalBytesRetained: false,
    configurationProjection: 'shared operational credential filtering on extension_data,recipe,user_recipe_values,model_config,container; shared clean on all structured records',
  } }
  if (result.id.length > 4096 || result.title.length > 4096 || Buffer.byteLength(JSON.stringify(result)) > maxBytes) throw new SourceLimit('Goose conversation limit exceeded')
  return result
}
export interface GooseV2Inventory {
  readonly format: 'session-json' | 'legacy-jsonl'
  readonly files: readonly (File & { digest: string })[]
  readonly fingerprint: string
}
/** Bounded, operator-selected file inventory for the versioned producer. */
export function gooseV2Inventory(root: string, format: GooseV2Inventory['format']): GooseV2Inventory {
  const base = safeRoot(root), files = inventory(base,format)
  if (files.length > 256 || files.reduce((sum,file) => sum + file.size,0) > 64*1024*1024 || files.some(file => file.size > maxBytes)) throw new SourceLimit('Goose v2 inventory limit exceeded')
  const entries = files.map(file => ({...file,digest:byteDigest(readBytes(base,file))}))
  return {format,files:entries,fingerprint:digest([base,format,entries.map(({relative,digest})=>[relative,digest])])}
}
export function gooseV2Read(root:string, entry:GooseV2Inventory['files'][number], format:GooseV2Inventory['format']): ArchiveConversation {
  const base=safeRoot(root)
  const name=relative(base,entry.path)
  if(!name||name==='..'||name.startsWith(`..${sep}`)||isAbsolute(name)||name.split(sep).join('/')!==entry.relative ||
     !entry.relative.endsWith(format==='session-json'?'.json':'.jsonl'))throw new Error('Goose source changed')
  const bytes=readBytes(base,entry)
  if(byteDigest(bytes)!==entry.digest)throw new Error('Goose source changed')
  const input=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
  let session:Row,records:Row[]
  if(format==='session-json'){
    session=object(JSON.parse(input))
    if(!Array.isArray(session.conversation))throw new Error('invalid Goose conversation')
    records=session.conversation.map(object)
  }else{
    const lines=input.split(/\r?\n/).filter(line=>line.trim())
    if(lines.length>100_001)throw new SourceLimit('Goose record limit exceeded')
    session={...object(JSON.parse(lines[0]??'')),id:basename(entry.relative,'.jsonl')}
    records=lines.slice(1).map(line=>object(JSON.parse(line)))
  }
  return conversation(session,records,entry.relative,format,entry.digest)
}
const sessionFields = ['id','name','description','user_set_name','session_type','working_dir','created_at','updated_at','extension_data','total_tokens','input_tokens','output_tokens','cache_read_tokens','cache_write_tokens','accumulated_total_tokens','accumulated_input_tokens','accumulated_output_tokens','accumulated_cache_read_tokens','accumulated_cache_write_tokens','accumulated_cost','schedule_id','recipe_json','user_recipe_values_json','provider_name','model_config_json','goose_mode','archived_at','project_id','parent_session_id','system_prompt_override','system_prompt_extras_json','container_id']
const messageFields = ['id','message_id','session_id','role','content_json','created_timestamp','timestamp','tokens','metadata_json']
const codecs: Record<string,string> = { extension_data:'extension_data', recipe_json:'recipe', user_recipe_values_json:'user_recipe_values', model_config_json:'model_config', system_prompt_extras_json:'system_prompt_extras', content_json:'content', metadata_json:'metadata' }
function decodeRow(row: Row, fields: string[]): Row {
  const result: Row = {}
  for (const field of fields) {
    let value = row[field]
    if (field in codecs && value !== null && row[`__type_${field}`] !== 'text') throw new Error('invalid Goose JSON storage')
    if (value instanceof Uint8Array) value = strictText(value)
    if (field in codecs && value !== null) {
      if (typeof value !== 'string') throw new Error('invalid Goose structured cell')
      value = clean(JSON.parse(value))
    }
    result[codecs[field] ?? field] = value
  }
  return result
}
export async function goosePage(root: string, source: string, limit = 5, cursor?: string, options: SnapshotOptions & { format?: GooseFormat } = {}): Promise<ConversationPage> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) throw new Error('invalid Goose limit')
  const format = options.format ?? 'sqlite'
  if (!['sqlite','session-json','legacy-jsonl'].includes(format)) throw new Error('unsupported Goose format')
  cancelled(options.signal)
  const base = safeRoot(root)
  if (format !== 'sqlite') {
    const files = inventory(base, format)
    const binding = digest([source,base,format,files.map(file => [file.relative,file.identity])])
    const offset = conversationOffset(binding,cursor), conversations: ArchiveConversation[] = [], errors: ConversationPage['errors'] = []
    for (const file of files.slice(offset,offset+limit)) {
      cancelled(options.signal)
      try {
        const input = read(base,file)
        let session: Row, records: Row[]
        if (format === 'session-json') {
          session = object(JSON.parse(input))
          if (!Array.isArray(session.conversation)) throw new Error('invalid Goose conversation')
          records = session.conversation.map(object)
        } else {
          const lines = input.split(/\r?\n/).filter(line => line.trim())
          if (lines.length > 100_001) throw new SourceLimit('Goose record limit exceeded')
          session = { ...object(JSON.parse(lines[0] ?? '')), id: basename(file.relative,'.jsonl') }
          records = lines.slice(1).map(line => object(JSON.parse(line)))
        }
        conversations.push(conversation(session,records,file.relative,format,digest(input)))
      } catch (error) { errors.push({ file:file.relative, code:error instanceof SourceLimit ? 'source_limit_exceeded' : 'invalid_source' }) }
    }
    // Detect replacements after inventory/read, including ancestor substitutions.
    if (digest(inventory(safeRoot(base),format)) !== digest(files)) throw new Error('Goose source changed')
    return { conversations, errors, total:files.length, nextCursor:offset+limit<files.length ? conversationCursor(binding,offset+limit) : null }
  }
  const snapshot = await snapshotDatabase(base,'sessions.db',options)
  let db: DatabaseSync | undefined
  try {
    cancelled(options.signal)
    db = new DatabaseSync(snapshot.path,{ readOnly:true })
    const columns = new Map<string,string[]>()
    for (const table of ['schema_version','sessions','messages']) {
      if (db.prepare('SELECT type FROM sqlite_master WHERE name=?').get(table)?.type !== 'table') throw new Error('unsupported Goose schema')
      columns.set(table,db.prepare(`PRAGMA table_info(${table})`).all().map(row => String(row.name)))
    }
    if (!columns.get('schema_version')!.includes('version') || db.prepare('SELECT MAX(version) AS version FROM schema_version').get()?.version !== 18) throw new Error('unsupported Goose schema version; expected 18')
    // Only schema 18 is supported. Missing columns indicate an incomplete schema,
    // never a request to migrate or infer a historical version.
    if (sessionFields.some(field => !columns.get('sessions')!.includes(field)) || messageFields.some(field => !columns.get('messages')!.includes(field))) throw new Error('unsupported Goose schema 18 columns')
    if (db.prepare("SELECT 1 FROM sessions WHERE typeof(id)!='text' OR length(CAST(id AS BLOB)) NOT BETWEEN 1 AND 4096 LIMIT 1").get() || db.prepare("SELECT 1 FROM messages WHERE typeof(id)!='integer' OR typeof(session_id)!='text' OR typeof(role)!='text' OR typeof(content_json)!='text' OR (metadata_json IS NOT NULL AND typeof(metadata_json)!='text') OR (message_id IS NOT NULL AND typeof(message_id)!='text') LIMIT 1").get()) throw new Error('invalid Goose native identity')
    if (db.prepare('SELECT 1 FROM messages m LEFT JOIN sessions s ON CAST(s.id AS BLOB)=CAST(m.session_id AS BLOB) WHERE s.id IS NULL LIMIT 1').get()) throw new Error('invalid Goose orphan identity')
    if (db.prepare('SELECT 1 FROM sessions GROUP BY CAST(id AS BLOB) HAVING count(*)>1 LIMIT 1').get() || db.prepare('SELECT 1 FROM messages GROUP BY id HAVING count(*)>1 LIMIT 1').get()) throw new Error('invalid Goose duplicate physical identity')
    const total = Number(db.prepare('SELECT count(*) AS n FROM sessions').get()!.n)
    if (total > 100_000) throw new SourceLimit('Goose session limit exceeded')
    const binding = digest([source,base,format,snapshot.revision]), offset = conversationOffset(binding,cursor)
    const conversations: ArchiveConversation[] = [], errors: ConversationPage['errors'] = []
    const select = (fields: string[]) => fields.map(field => `CASE WHEN typeof("${field}")='text' THEN CAST("${field}" AS BLOB) ELSE "${field}" END AS "${field}",typeof("${field}") AS "__type_${field}"`).join(',')
    const lengths = (fields: string[]) => fields.map(field => `coalesce(length(CAST("${field}" AS BLOB)),0)`).join('+')
    const refs = db.prepare('SELECT rowid AS position, CAST(id AS BLOB) AS identity FROM sessions ORDER BY CAST(id AS BLOB) LIMIT ? OFFSET ?').all(limit,offset)
    for (const ref of refs) {
      cancelled(options.signal)
      let errorId = `sessions.db#row:${ref.position}`
      try {
        const nativeId = identifier(strictText(ref.identity)); errorId = nativeId
        const stats = db.prepare(`SELECT count(*) AS n,coalesce(sum(${lengths(messageFields)}),0) AS bytes FROM messages WHERE CAST(session_id AS BLOB)=?`).get(ref.identity as Uint8Array)!
        const sessionBytes = Number(db.prepare(`SELECT ${lengths(sessionFields)} AS bytes FROM sessions WHERE rowid=?`).get(ref.position as number)!.bytes)
        if (Number(stats.n)>100_000 || (Number(stats.bytes)+sessionBytes)*24+Number(stats.n)*4096 > maxBytes) throw new SourceLimit('Goose conversation limit exceeded')
        const session = decodeRow(db.prepare(`SELECT ${select(sessionFields)} FROM sessions WHERE rowid=?`).get(ref.position as number)!,sessionFields)
        identifier(session.id)
        const rows: Row[] = []
        for (const row of db.prepare(`SELECT ${select(messageFields)} FROM messages WHERE CAST(session_id AS BLOB)=? ORDER BY created_timestamp,id`).iterate(ref.identity as Uint8Array)) {
          cancelled(options.signal)
          const decoded = decodeRow(row,messageFields)
          if (identifier(decoded.session_id)!==nativeId) throw new Error('invalid Goose identity')
          rows.push({ id:decoded.message_id,role:decoded.role,created:decoded.created_timestamp,content:decoded.content,metadata:decoded.metadata,_sqliteRowId:decoded.id,_sqlite:{ timestamp:decoded.timestamp,tokens:decoded.tokens,session_id:decoded.session_id } })
        }
        conversations.push(conversation(session,rows,'sessions.db',format,snapshot.revision))
      } catch (error) { cancelled(options.signal); errors.push({ file:errorId,code:error instanceof SourceLimit ? 'source_limit_exceeded' : 'invalid_source' }) }
    }
    return { conversations,errors,total,nextCursor:offset+limit<total ? conversationCursor(binding,offset+limit) : null }
  } finally { try { db?.close() } finally { await snapshot.dispose() } }
}
