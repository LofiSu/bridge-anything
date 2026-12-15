import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { snapshotDatabase, type SnapshotOptions } from './sqlite-snapshot.ts';
import { conversationCursor, conversationOffset, type ConversationPage } from './conversation-page.ts';
import { clean as redactArchiveFields, type ArchiveConversation } from './store.ts';
interface Options extends SnapshotOptions {
    maxSessions?: number;
    maxMessages?: number;
    maxConversationBytes?: number;
    databaseName?: string;
}
type Row = Record<string, unknown>;
class SourceLimit extends Error {
}
// Read-only physical history, pinned to anomalyco/opencode e673ccdcf519ad396e622a603781fe15d5ebd224.
// sql.ts 8684925220d9edeecdb066ca1b2d82afe4f46359; history.ts 8fa523245d6a753b0f0599ac31a2f8e63c7b3148.
// Operational permissions, share URLs and execution claims are deliberately not exported.
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sessionFields = ['id', 'project_id', 'workspace_id', 'parent_id', 'fork_session_id', 'fork_boundary', 'slug', 'directory', 'path', 'title', 'version', 'summary_additions', 'summary_deletions', 'summary_files', 'summary_diffs', 'metadata', 'cost', 'tokens_input', 'tokens_output', 'tokens_reasoning', 'tokens_cache_read', 'tokens_cache_write', 'revert', 'agent', 'model', 'time_created', 'time_updated', 'time_busy', 'time_idle', 'time_viewed', 'idle_outcome', 'time_compacting', 'time_archived'];
const messageFields = ['id', 'session_id', 'type', 'seq', 'time_created', 'time_updated', 'data'];
const partFields = ['id', 'message_id', 'session_id', 'ordinal', 'type', 'call_id', 'time_created', 'time_updated', 'data'];
function cancelled(signal?: AbortSignal) { if (signal?.aborted)
    throw new Error('OpenCode export cancelled'); }
function bound(value: number, max: number) { if (!Number.isSafeInteger(value) || value < 1 || value > max)
    throw new Error('invalid OpenCode limit'); return value; }
function object(value: unknown): Row { if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid OpenCode record'); return value as Row; }
function identity(value: unknown): string {
    if (!(value instanceof Uint8Array) || value.length < 1 || value.length > 4096)
        throw new Error('invalid OpenCode identity');
    const result = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(value);
    if (result.includes('\0') || !Buffer.from(result).equals(Buffer.from(value)))
        throw new Error('invalid OpenCode identity');
    return result;
}
function textId(value: unknown): string {
    if (typeof value !== 'string') throw new Error('invalid OpenCode identity');
    const decoded = identity(Buffer.from(value));
    if (decoded !== value) throw new Error('invalid OpenCode identity');
    return decoded;
}
function time(value: unknown): string | null {
    if (value === undefined || value === null)
        return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(new Date(value).getTime()))
        throw new Error('invalid OpenCode time');
    return new Date(value).toISOString();
}
function projectionText(value: unknown): string {
    if (typeof value === 'string')
        return value;
    if (Array.isArray(value))
        return value.map(projectionText).filter(Boolean).join('\n');
    if (!value || typeof value !== 'object')
        return '';
    const row = value as Row;
    if (typeof row.text === 'string')
        return row.text;
    if (typeof row.summary === 'string')
        return row.summary;
    if (row.type === 'tool')
        return JSON.stringify(row);
    return projectionText(row.content);
}
function decoded(row: Row, fields: string[]): {
    values: Row;
    raw: Row;
} {
    const values: Row = {}, raw: Row = {}, types: Row = {};
    for (const [index, field] of fields.entries()) {
        const cell = row[field], type = row[`__type${index}`];
        types[field] = type;
        if (cell instanceof Uint8Array) {
            let text: string;
            try {
                text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(cell);
            }
            catch {
                text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(cell);
            }
            values[field] = text;
            raw[field] = type === 'text' && Buffer.from(text).equals(Buffer.from(cell)) ? text : { encoding: 'base64', data: Buffer.from(cell).toString('base64'), storageType: type };
        }
        else
            values[field] = raw[field] = cell;
    }
    raw._storageTypes = types;
    return { values, raw };
}
// SQL JSON is otherwise opaque to ArchiveStore's object-key policy. Parse and
// filter it before raw or text serialization. Only changed cells lose their
// original string/byte copy; retaining that copy would reintroduce credentials.
function structuredCell(record: { values: Row; raw: Row }, field: string, required = false): unknown {
    const original = record.values[field];
    if (original === undefined || original === null) return original;
    let parsed: unknown;
    try { parsed = JSON.parse(String(original)); }
    catch (error) {
        if (required) throw error;
        record.values[field] = record.raw[field] = '[OMITTED: malformed structured JSON]';
        record.raw._archiveRedaction = { policy: 'archive credential fields', originalBytesRetained: false };
        return undefined;
    }
    const filtered = redactArchiveFields(parsed);
    if (JSON.stringify(parsed) !== JSON.stringify(filtered)) {
        record.raw[field] = filtered;
        record.raw._archiveRedaction = { policy: 'archive credential fields', originalBytesRetained: false };
    }
    return filtered;
}
function normalized(id: string, row: Row, data: Row, parts: Row[], raw: Row, v2: boolean): ArchiveConversation['messages'][number] {
    const role = v2 ? textId(row.type) : textId(data.role);
    const inline = Array.isArray(data.content) ? data.content : [];
    const content = v2 && role === 'assistant' ? [...parts, ...inline] : parts.length ? parts : data;
    return { id, role, content: projectionText(content), timestamp: time(row.time_created ?? object(data.time ?? {}).created), raw };
}
function validateName(name: string) {
    if (!name || name === '.' || name === '..' || /[/\\\x00-\x1f]/.test(name) || Buffer.byteLength(name) > 255)
        throw new Error('invalid source database name');
}
type EventRecord = { seq: number; id: string; type: string; data: Row };
type EventMessage = { seq: number; info: Row; parts: Map<string, { seq: number; data: Row; raw: Row }> };
function eventData(value: unknown, maxBytes: number): Row {
    if (typeof value !== 'string' || Buffer.byteLength(value) > maxBytes)
        throw new SourceLimit('OpenCode event size limit exceeded');
    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    }
    catch {
        throw new Error('invalid OpenCode event data');
    }
    return object(redactArchiveFields(parsed));
}
function eventSessionFields(columns: Map<string, Set<string>>): string[] {
    const allowed = ['id', 'project_id', 'workspace_id', 'parent_id', 'slug', 'directory', 'title', 'version', 'summary_additions', 'summary_deletions', 'summary_files', 'summary_diffs', 'cost', 'tokens_input', 'tokens_output', 'tokens_reasoning', 'tokens_cache_read', 'tokens_cache_write', 'revert', 'agent', 'model', 'time_created', 'time_updated', 'time_compacting', 'time_archived'];
    return allowed.filter(field => columns.get('session')?.has(field));
}
async function eventLayoutPage(db: DatabaseSync, source: string, name: string, revision: string, limit: number, cursor: string | undefined, maxSessions: number, maxMessages: number, maxBytes: number, columns: Map<string, Set<string>>, signal?: AbortSignal): Promise<ConversationPage> {
    const required = { event: ['id', 'aggregate_id', 'seq', 'type', 'data'], session: ['id', 'title', 'time_created', 'time_updated'] };
    for (const [table, fields] of Object.entries(required)) {
        if (!columns.has(table) || fields.some(field => !columns.get(table)!.has(field)))
            throw new Error('unsupported OpenCode event schema');
    }
    const total = Number(db.prepare('SELECT count(*) AS n FROM session').get()!.n);
    if (total > maxSessions)
        throw new SourceLimit('OpenCode session limit exceeded');
    const binding = digest([source, revision, 'opencode-event-log-v1']);
    const offset = conversationOffset(binding, cursor);
    const sessions = db.prepare(`SELECT ${eventSessionFields(columns).join(',')} FROM session ORDER BY CAST(id AS BLOB) LIMIT ? OFFSET ?`).all(limit, offset);
    const conversations: ArchiveConversation[] = [], errors: ConversationPage['errors'] = [];
    const eventCount = db.prepare('SELECT count(*) AS n FROM event WHERE CAST(aggregate_id AS BLOB)=CAST(? AS BLOB)');
    const eventRows = db.prepare('SELECT id,aggregate_id,seq,type,length(CAST(data AS BLOB)) AS data_bytes,CASE WHEN length(CAST(data AS BLOB)) <= ? THEN data END AS data FROM event WHERE CAST(aggregate_id AS BLOB)=CAST(? AS BLOB) ORDER BY seq');
    for (const session of sessions) {
        cancelled(signal);
        let errorId = `${name}#event-session`;
        try {
            const id = textId(session.id);
            errorId = id;
            const eventTotal = Number(eventCount.get(id)!.n);
            if (eventTotal > Math.max(1024, maxMessages * 64))
                throw new SourceLimit('OpenCode event count limit exceeded');
            const eventBytes = db.prepare('SELECT coalesce(sum(length(CAST(data AS BLOB))),0) AS bytes FROM event WHERE CAST(aggregate_id AS BLOB)=CAST(? AS BLOB)').get(id);
            if (typeof eventBytes?.bytes !== 'number' || eventBytes.bytes > maxBytes)
                throw new SourceLimit('OpenCode event byte limit exceeded');
            const messages = new Map<string, EventMessage>(), order: string[] = [];
            const records: EventRecord[] = [];
            const sequences = new Set<number>();
            let sessionInfo: Row | undefined;
            let estimated = 1024;
            for (const row of eventRows.iterate(maxBytes, id)) {
                cancelled(signal);
                const eventId = textId(row.id), aggregateId = textId(row.aggregate_id), seqValue = row.seq;
                if (typeof seqValue !== 'number' || !Number.isSafeInteger(seqValue) || seqValue < 0 || aggregateId !== id || typeof row.type !== 'string' || !row.type)
                    throw new Error('invalid OpenCode event identity');
                const seq = seqValue;
                if (sequences.has(seq))
                    throw new Error('invalid OpenCode event sequence');
                sequences.add(seq);
                if (typeof row.data_bytes !== 'number' || row.data_bytes > maxBytes || typeof row.data !== 'string')
                    throw new SourceLimit('OpenCode event size limit exceeded');
                const data = eventData(row.data, maxBytes);
                estimated += Buffer.byteLength(JSON.stringify(data)) + 256;
                if (!Number.isSafeInteger(estimated) || estimated > maxBytes)
                    throw new SourceLimit('OpenCode conversation byte limit exceeded');
                records.push({ seq, id: eventId, type: row.type, data });
                if (row.type === 'session.created.1' || row.type === 'session.updated.1') {
                    const info = object(data.info);
                    if (info.id !== undefined && textId(info.id) !== id)
                        throw new Error('invalid OpenCode session event identity');
                    sessionInfo = info;
                }
                else if (row.type === 'message.updated.1') {
                    const info = object(data.info), messageId = textId(info.id);
                    if (info.sessionID !== undefined && textId(info.sessionID) !== id)
                        throw new Error('invalid OpenCode message session');
                    if (typeof info.role !== 'string')
                        throw new Error('invalid OpenCode message role');
                    if (!messages.has(messageId))
                        order.push(messageId);
                    const previous = messages.get(messageId);
                    messages.set(messageId, { seq, info, parts: previous?.parts ?? new Map() });
                }
                else if (row.type === 'message.part.updated.1') {
                    const part = object(data.part), messageId = textId(part.messageID), partId = textId(part.id);
                    if (part.sessionID !== undefined && textId(part.sessionID) !== id)
                        throw new Error('invalid OpenCode part session');
                    const message = messages.get(messageId);
                    if (!message)
                        throw new Error('invalid OpenCode part parent');
                    message.parts.set(partId, { seq, data: part, raw: data });
                }
                else {
                    throw new Error('unsupported OpenCode event type');
                }
            }
            if (messages.size > maxMessages)
                throw new SourceLimit('OpenCode message limit exceeded');
            const normalizedMessages: ArchiveConversation['messages'] = [];
            for (const messageId of order) {
                const message = messages.get(messageId)!;
                const info = message.info, parts = [...message.parts.values()].sort((a, b) => a.seq - b.seq);
                const rawParts = parts.map(part => part.raw);
                const raw = { info, parts: rawParts };
                normalizedMessages.push({ id: messageId, role: textId(info.role), content: projectionText(parts.map(part => part.data)), timestamp: time(object(info.time ?? {}).created), raw });
            }
            const rowTitle = typeof session.title === 'string' ? session.title : undefined;
            const infoTitle = sessionInfo && typeof sessionInfo.title === 'string' ? sessionInfo.title : undefined;
            const conversation: ArchiveConversation = { id, title: rowTitle ?? infoTitle ?? id, messages: normalizedMessages, raw: { format: 'opencode', formatVersion: 'event-log-v1', view: 'event-replay', sourceFile: name, nativeConversationId: id, snapshotRevision: revision, omittedTables: ['account', 'account_state', 'control_account', 'credential', 'session_share'], session: redactArchiveFields(session), sessionInfo, records } };
            if (Buffer.byteLength(JSON.stringify(conversation)) > maxBytes)
                throw new SourceLimit('OpenCode conversation byte limit exceeded');
            conversations.push(conversation);
        }
        catch (error) {
            cancelled(signal);
            errors.push({ file: errorId, code: error instanceof SourceLimit ? 'source_limit_exceeded' : 'invalid_source' });
        }
    }
    return { conversations, errors, total, nextCursor: offset + limit < total ? conversationCursor(binding, offset + limit) : null };
}
export async function opencodePage(root: string, source: string, limit = 5, cursor?: string, options: Options = {}): Promise<ConversationPage> {
    bound(limit, 10);
    cancelled(options.signal);
    const maxSessions = bound(options.maxSessions ?? 100000, 100000), maxMessages = bound(options.maxMessages ?? 100000, 100000);
    const maxBytes = bound(options.maxConversationBytes ?? 32 * 1024 ** 2, 32 * 1024 ** 2);
    const name = options.databaseName ?? 'opencode.db';
    validateName(name);
    // Only automatic selection may fall back when the default DB is absent.
    // Explicit filenames are exclusive profile selections; never substitute legacy history.
    // Links, access failures and corrupt DBs always fail closed.
    try {
        lstatSync(join(root, name));
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
            throw error;
        if (options.databaseName !== undefined)
            throw new Error('selected OpenCode database unavailable');
        return legacyPage(root, source, limit, cursor, maxSessions, maxMessages, maxBytes, options.signal);
    }
    const snapshot = await snapshotDatabase(root, name, options);
    let db: DatabaseSync | undefined;
    try {
        cancelled(options.signal);
        db = new DatabaseSync(snapshot.path, { readOnly: true });
        const columns = new Map<string, Set<string>>();
        for (const table of ['session_v2', 'session_message', 'session_part', 'session', 'message', 'part', 'kv']) {
            const schema = db.prepare('SELECT type FROM sqlite_master WHERE name=?').get(table);
            if (schema && schema.type !== 'table')
                throw new Error('unsupported OpenCode schema');
            if (schema)
                columns.set(table, new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(r => String(r.name))));
        }
        for (const table of ['event', 'event_sequence']) {
            const schema = db.prepare('SELECT type FROM sqlite_master WHERE name=?').get(table);
            if (schema && schema.type !== 'table')
                throw new Error('unsupported OpenCode schema');
            if (schema)
                columns.set(table, new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(r => String(r.name))));
        }
        const eventSession = columns.get('session');
        const eventSchema = columns.get('event');
        const hasEventLayout = eventSchema?.has('aggregate_id') && eventSchema.has('seq') && eventSchema.has('type') && eventSchema.has('data') &&
            eventSession?.has('project_id') && eventSession.has('slug') && eventSession.has('directory') && eventSession.has('version');
        if (hasEventLayout)
            return await eventLayoutPage(db, source, name, snapshot.revision, limit, cursor, maxSessions, maxMessages, maxBytes, columns, options.signal);
        const requireTable = (table: string, fields: string[]) => { if (!columns.has(table) || fields.some(f => !columns.get(table)!.has(f)))
            throw new Error('unsupported OpenCode schema'); };
        const hasV2 = columns.has('session_v2') || columns.has('session_message') || columns.has('session_part');
        if (hasV2) {
            requireTable('session_v2', ['id', 'title', 'time_created', 'time_updated']);
            requireTable('session_message', messageFields);
            if (columns.has('session_part'))
                requireTable('session_part', partFields.filter(f => f !== 'id'));
        }
        let completed = false;
        if (columns.has('kv')) {
            requireTable('kv', ['key', 'value']);
            const state = db.prepare("SELECT CASE WHEN length(CAST(value AS BLOB)) <= 4096 THEN CAST(value AS BLOB) END AS value FROM kv WHERE CAST(key AS BLOB)=CAST('migration.v1-v2' AS BLOB)").get();
            if (state) {
                const value = object(JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(state.value as Uint8Array)));
                if (!['sessions', 'completed'].includes(String(value.phase)))
                    throw new Error('invalid OpenCode migration state');
                completed = value.phase === 'completed';
            }
        }
        const hasV1 = !completed && (columns.has('session') || columns.has('message') || columns.has('part'));
        if (hasV1) {
            requireTable('session', ['id', 'title', 'time_created', 'time_updated']);
            requireTable('message', messageFields.filter(f => !['type', 'seq'].includes(f)));
            requireTable('part', partFields.filter(f => !['ordinal', 'type', 'call_id'].includes(f)));
        }
        if (!hasV2 && !hasV1)
            throw new Error('unsupported OpenCode schema');
        const active = [...(hasV2 ? ['session_v2', 'session_message', ...(columns.has('session_part') ? ['session_part'] : [])] : []), ...(hasV1 ? ['session', 'message', 'part'] : [])];
        for (const table of active) {
            for (const field of ['id', 'session_id', 'message_id'].filter(f => columns.get(table)!.has(f))) {
                if (db.prepare(`SELECT 1 FROM ${table} WHERE typeof(${field})!='text' OR length(CAST(${field} AS BLOB)) NOT BETWEEN 1 AND 4096 LIMIT 1`).get())
                    throw new Error('invalid OpenCode native identity');
            }
            const keys = table === 'session_part' ? 'message_id,ordinal' : 'id';
            if (db.prepare(`SELECT 1 FROM ${table} GROUP BY ${keys} HAVING count(*)>1 LIMIT 1`).get())
                throw new Error('invalid OpenCode duplicate identity');
        }
        for (const [sessions, messages, parts, v2] of [...(hasV2 ? [['session_v2', 'session_message', columns.has('session_part') ? 'session_part' : '', true] as const] : []), ...(hasV1 ? [['session', 'message', 'part', false] as const] : [])]) {
            if (db.prepare(`SELECT 1 FROM ${messages} m LEFT JOIN ${sessions} s ON CAST(s.id AS BLOB)=CAST(m.session_id AS BLOB) WHERE s.id IS NULL LIMIT 1`).get())
                throw new Error('invalid OpenCode message parent');
            if (parts && db.prepare(`SELECT 1 FROM ${parts} p LEFT JOIN ${messages} m ON CAST(m.id AS BLOB)=CAST(p.message_id AS BLOB) AND CAST(m.session_id AS BLOB)=CAST(p.session_id AS BLOB) WHERE m.id IS NULL LIMIT 1`).get())
                throw new Error('invalid OpenCode part parent');
            if (v2 && (db.prepare(`SELECT 1 FROM ${messages} WHERE typeof(seq)!='integer' OR seq<0 LIMIT 1`).get() || db.prepare(`SELECT 1 FROM ${messages} GROUP BY session_id,seq HAVING count(*)>1 LIMIT 1`).get()))
                throw new Error('invalid OpenCode sequence');
            if (parts === 'session_part' && db.prepare('SELECT 1 FROM session_part WHERE typeof(ordinal)!=\'integer\' OR ordinal<0 LIMIT 1').get())
                throw new Error('invalid OpenCode ordinal');
        }
        const sessionUnion = [hasV2 ? 'SELECT rowid AS position, CAST(id AS BLOB) AS id, \'session_v2\' AS layout FROM session_v2' : '', hasV1 ? `SELECT rowid AS position, CAST(id AS BLOB) AS id, 'session' AS layout FROM session ${hasV2 ? 'WHERE NOT EXISTS (SELECT 1 FROM session_v2 v WHERE CAST(v.id AS BLOB)=CAST(session.id AS BLOB))' : ''}` : ''].filter(Boolean).join(' UNION ALL ');
        const total = Number(db.prepare(`SELECT count(*) AS n FROM (${sessionUnion})`).get()!.n);
        if (total > maxSessions)
            throw new SourceLimit('OpenCode session limit exceeded');
        const binding = digest([source, snapshot.revision, 'opencode-physical-all-v1']);
        const offset = conversationOffset(binding, cursor);
        const references = db.prepare(`SELECT * FROM (${sessionUnion}) ORDER BY id LIMIT ? OFFSET ?`).all(limit, offset);
        const conversations: ArchiveConversation[] = [], errors: ConversationPage['errors'] = [];
        for (const ref of references) {
            cancelled(options.signal);
            let errorId = `${name}#${ref.layout}.rowid:${ref.position}`;
            try {
                const id = identity(ref.id);
                errorId = id;
                const v2 = ref.layout === 'session_v2', table = v2 ? 'session_v2' : 'session', messages = v2 ? 'session_message' : 'message', parts = v2 ? (columns.has('session_part') ? 'session_part' : '') : 'part';
                const fields = (t: string, names: string[]) => names.filter(f => columns.get(t)!.has(f));
                const selections = (names: string[]) => names.map((f, i) => `CASE WHEN typeof("${f}")='text' THEN CAST("${f}" AS BLOB) ELSE "${f}" END AS "${f}",typeof("${f}") AS __type${i}`).join(',');
                const selectedSessions = fields(table, sessionFields), selectedMessages = fields(messages, messageFields), selectedParts = parts ? fields(parts, partFields) : [];
                let estimated = 1024, count = 0;
                for (const [t, selected, where] of [[table, selectedSessions, 'CAST(id AS BLOB)=?'], [messages, selectedMessages, 'CAST(session_id AS BLOB)=?'], ...(parts ? [[parts, selectedParts, 'CAST(session_id AS BLOB)=?'] as const] : [])] as const) {
                    const sizes = db.prepare(`SELECT count(*) AS n,coalesce(sum(${selected.map(f => `coalesce(length(CAST("${f}" AS BLOB)),0)`).join('+')}),0) AS bytes FROM ${t} WHERE ${where}`).get(ref.id as SQLInputValue)!;
                    const n = Number(sizes.n);
                    if (t === messages)
                        count = n;
                    estimated += Number(sizes.bytes) * 24 + n * (256 + selected.length * 128);
                    if (n > maxMessages || !Number.isSafeInteger(estimated) || estimated > maxBytes)
                        throw new SourceLimit('OpenCode conversation byte or record limit exceeded');
                }
                if (count > maxMessages)
                    throw new SourceLimit('OpenCode message limit exceeded');
                const session = decoded(db.prepare(`SELECT ${selections(selectedSessions)} FROM ${table} WHERE rowid=?`).get(ref.position as SQLInputValue)!, selectedSessions);
                for (const field of ['fork_boundary', 'summary_diffs', 'metadata', 'revert', 'model']) structuredCell(session, field);
                const records: Row[] = [], normalizedMessages: ArchiveConversation['messages'] = [];
                for (const row of db.prepare(`SELECT ${selections(selectedMessages)} FROM ${messages} WHERE CAST(session_id AS BLOB)=? ORDER BY ${v2 ? 'seq' : 'time_created,id'}`).iterate(ref.id as SQLInputValue)) {
                    cancelled(options.signal);
                    const messageId = identity(row.id);
                    if (identity(row.session_id) !== id)
                        throw new Error('invalid OpenCode identity');
                    const message = decoded(row, selectedMessages), data = object(structuredCell(message, 'data', true));
                    const partData: Row[] = [], rawParts: Row[] = [];
                    if (parts)
                        for (const part of db.prepare(`SELECT ${selections(selectedParts)} FROM ${parts} WHERE CAST(session_id AS BLOB)=? AND CAST(message_id AS BLOB)=? ORDER BY ${v2 ? 'ordinal' : 'id'}`).iterate(ref.id as SQLInputValue, row.id as SQLInputValue)) {
                            cancelled(options.signal);
                            if (identity(part.session_id) !== id || identity(part.message_id) !== messageId)
                                throw new Error('invalid OpenCode part identity');
                            const p = decoded(part, selectedParts), value = object(structuredCell(p, 'data', true));
                            const partId = v2 ? `derived:${digest([source, id, messageId, p.values.ordinal])}` : identity(part.id);
                            rawParts.push({ ...p.raw, nativePartId: v2 ? null : partId, derivedPartId: v2 ? partId : null });
                            partData.push({ ...value, ...(v2 ? { type: p.values.type } : {}), id: partId });
                        }
                    const raw = { ...message.raw, parts: rawParts };
                    records.push(raw);
                    normalizedMessages.push(normalized(messageId, message.values, data, v2 && message.values.type !== 'assistant' ? [] : partData, raw, v2));
                }
                const conversation: ArchiveConversation = { id, title: typeof session.values.title === 'string' ? session.values.title : id, messages: normalizedMessages, raw: { format: 'opencode', formatVersion: v2 ? (parts ? 'split-v2' : 'embedded-v2') : 'sqlite-v1', view: 'physical-all', omittedSessionFields: ['permission', 'share_url', 'execution claim'], order: v2 ? 'session_message.seq' : 'message.time_created,id;part.id', timestampUnit: 'epoch-milliseconds', sourceFile: name, nativeConversationId: id, snapshotRevision: snapshot.revision, media: 'pending content-addressed extraction; references only', session: session.raw, records } };
                if (Buffer.byteLength(JSON.stringify(conversation)) > maxBytes)
                    throw new SourceLimit('OpenCode conversation byte limit exceeded');
                conversations.push(conversation);
            }
            catch (error) {
                cancelled(options.signal);
                errors.push({ file: errorId, code: error instanceof SourceLimit ? 'source_limit_exceeded' : 'invalid_source' });
            }
        }
        return { conversations, errors, total, nextCursor: offset + limit < total ? conversationCursor(binding, offset + limit) : null };
    }
    finally {
        try {
            db?.close();
        }
        finally {
            await snapshot.dispose();
        }
    }
}
interface LegacyFile {
    path: string;
    name: string;
    size: number;
    revision: string;
}
function legacyPage(root: string, source: string, limit: number, cursor: string | undefined, maxSessions: number, maxMessages: number, maxBytes: number, signal?: AbortSignal): ConversationPage {
    const base = resolve(root), stat = lstatSync(base);
    if (!stat.isDirectory() || stat.isSymbolicLink())
        throw new Error('unsafe OpenCode root');
    const canonical = realpathSync(base), files: LegacyFile[] = [];
    let visited = 0;
    const walk = (path: string, depth: number) => {
        cancelled(signal);
        if (depth > 16)
            throw new SourceLimit('OpenCode directory depth limit exceeded');
        for (const entry of readdirSync(path, { withFileTypes: true })) {
            if (++visited > 100000)
                throw new SourceLimit('OpenCode inventory limit exceeded');
            const child = join(path, entry.name);
            const s = lstatSync(child, { bigint: true });
            if (s.isSymbolicLink())
                throw new Error('unsafe OpenCode link');
            if (s.isDirectory())
                walk(child, depth + 1);
            else if (s.isFile() && entry.name.endsWith('.json'))
                files.push({ path: child, name: relative(canonical, child).split(sep).join('/'), size: Number(s.size), revision: [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':') });
        }
    };
    // Enumerate only native history subtrees, never auth/configuration files.
    const storage = join(canonical, 'storage');
    if (lstatSync(storage).isSymbolicLink() || !lstatSync(storage).isDirectory())
        throw new Error('unsafe OpenCode storage');
    for (const kind of ['session', 'message', 'part']) {
        const path = join(storage, kind);
        try {
            const s = lstatSync(path);
            if (s.isSymbolicLink() || !s.isDirectory())
                throw new Error('unsafe OpenCode history directory');
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
                throw error;
            continue;
        }
        walk(path, 0);
    }
    files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const sessions = files.filter(f => /^storage\/session\/[^/]+\/[^/]+\.json$/.test(f.name));
    if (!sessions.length)
        throw new Error('unsupported OpenCode legacy schema');
    if (sessions.length > maxSessions)
        throw new SourceLimit('OpenCode session limit exceeded');
    const binding = digest([source, canonical, stat.dev, stat.ino, files.map(f => [f.name, f.revision])]), offset = conversationOffset(binding, cursor);
    const load = (file: LegacyFile): Row => {
        cancelled(signal);
        if (file.size > maxBytes)
            throw new SourceLimit('OpenCode file size limit exceeded');
        // Recheck every ancestor at read time as inventory is not a trust boundary.
        let parent = canonical;
        for (const part of file.name.split('/')) {
            parent = join(parent, part);
            if (lstatSync(parent).isSymbolicLink())
                throw new Error('unsafe OpenCode link');
        }
        const fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
            const before = fstatSync(fd, { bigint: true });
            if ([before.dev, before.ino, before.size, before.mtimeNs, before.ctimeNs].join(':') !== file.revision)
                throw new Error('OpenCode source changed');
            const result = object(JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(fd))));
            const after = fstatSync(fd, { bigint: true });
            if ([after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs].join(':') !== file.revision)
                throw new Error('OpenCode source changed');
            const filtered = object(redactArchiveFields(result));
            if (JSON.stringify(result) !== JSON.stringify(filtered))
                filtered._archiveRedaction = { policy: 'archive credential fields', originalBytesRetained: false };
            return filtered;
        }
        finally {
            closeSync(fd);
        }
    };
    const conversations: ArchiveConversation[] = [], errors: ConversationPage['errors'] = [];
    for (const file of sessions.slice(offset, offset + limit)) {
        try {
            const session = load(file), id = textId(session.id);
            if (file.name.split('/').at(-1) !== id + '.json')
                throw new Error('OpenCode session identity mismatch');
            const owned = files.filter(f => f.name.startsWith(`storage/message/${id}/`) && f.name.split('/').length === 4);
            if (owned.length > maxMessages)
                throw new SourceLimit('OpenCode message limit exceeded');
            if (owned.reduce((n, f) => n + f.size, file.size) * 24 > maxBytes)
                throw new SourceLimit('OpenCode conversation byte limit exceeded');
            const rows = owned.map(f => ({ file: f, data: load(f) })).sort((a, b) => a.file.name < b.file.name ? -1 : a.file.name > b.file.name ? 1 : 0);
            const messages: ArchiveConversation['messages'] = [];
            let bytes = file.size;
            for (const { file: mf, data } of rows) {
                const mid = textId(data.id);
                if (data.sessionID !== id || mf.name.split('/').at(-1) !== mid + '.json')
                    throw new Error('OpenCode message identity mismatch');
                const pf = files.filter(f => f.name.startsWith(`storage/part/${mid}/`) && f.name.split('/').length === 4);
                if (pf.length > maxMessages)
                    throw new SourceLimit('OpenCode part limit exceeded');
                bytes += mf.size + pf.reduce((n, f) => n + f.size, 0);
                if (bytes * 24 > maxBytes)
                    throw new SourceLimit('OpenCode conversation byte limit exceeded');
                const parts = pf.map(f => { const p = load(f); if (p.sessionID !== id || p.messageID !== mid || textId(p.id) + '.json' !== f.name.split('/').at(-1))
                    throw new Error('OpenCode part identity mismatch'); return p; }).sort((a, b) => textId(a.id) < textId(b.id) ? -1 : 1);
                messages.push(normalized(mid, {}, data, parts, { sourceFile: mf.name, data, parts }, false));
            }
            const metadata = Object.fromEntries(['id', 'slug', 'projectID', 'directory', 'parentID', 'title', 'version', 'time', 'summary', 'revert'].filter(key => key in session).map(key => [key, session[key]]));
            const conversation: ArchiveConversation = { id, title: typeof session.title === 'string' ? session.title : id, messages, raw: { format: 'opencode', formatVersion: 'legacy-json', view: 'physical-all', order: 'message native key;part.id', nativeConversationId: id, sourceFile: file.name, serializerRevision: 'dac73572e0ecf708d2968bb981e3fe65743dfbda', omittedSessionFields: ['permission', 'share'], session: metadata, media: 'pending extraction; references only' } };
            if (Buffer.byteLength(JSON.stringify(conversation)) > maxBytes)
                throw new SourceLimit('OpenCode conversation byte limit exceeded');
            conversations.push(conversation);
        }
        catch (error) {
            cancelled(signal);
            errors.push({ file: file.name, code: error instanceof SourceLimit ? 'source_limit_exceeded' : 'invalid_source' });
        }
    }
    return { conversations, errors, total: sessions.length, nextCursor: offset + limit < sessions.length ? conversationCursor(binding, offset + limit) : null };
}
