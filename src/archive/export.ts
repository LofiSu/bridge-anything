import { createHash } from 'node:crypto'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { realpathSync } from 'node:fs'
import { nativeFiles, readNative, type NativeKind } from './native.ts'
import { opencodePage } from './opencode.ts'
import { goosePage, type GooseFormat } from './goose.ts'
import { hermesPage } from './hermes.ts'
import { ArchiveStore } from './store.ts'
import { exportRemote, type GrokDependencies, type RemoteExportSource } from './remote-export.ts'

export interface LocalExportSource { project: string; kind: NativeKind|'cline-classic'|'cline-sdk'; root: string; databaseName?: string; gooseFormat?: GooseFormat }
export interface GeminiExportSource { project: string; kind: 'gemini-cli'; root: string }
export interface OmpExportSource { project: string; kind: 'omp'; root: string }
export interface GrokAppExportSource { project: string; kind: 'grok-app-local'; root: string }
export interface GrokBuildExportSource { project: string; kind: 'grok-build'; root: string }
export interface KimiCodeExportSource { project: string; kind: 'kimi-code'; root: string }
export interface CopilotCliExportSource { project: string; kind: 'copilot-cli'; root: string; workspace: string }
export interface QwenCodeExportSource { project: string; kind: 'qwen-code'; root: string; workspace: string }
export interface CrushShowExportSource { project: string; kind: 'crush-show-json'; root: string }
export interface VibeExportSource { project: string; kind: 'vibe-legacy-folder'|'vibe-unified-generation'|'vibe-unified-log'; root: string }
export interface CrushSqliteExportSource { project: string; kind: 'crush-sqlite-snapshot'; root: string }
export interface CursorTranscriptExportSource { project: string; kind: 'cursor-editor-jsonl'; root: string }
export interface CursorCliExportSource { project: string; kind: 'cursor-cli-sqlite'; root: string }
export interface CursorEditorExportSource { project: string; kind: 'cursor-editor-sqlite'; root: string }
export type ExportSource = LocalExportSource | GeminiExportSource | OmpExportSource | GrokAppExportSource | GrokBuildExportSource | KimiCodeExportSource | QwenCodeExportSource | CopilotCliExportSource | CrushShowExportSource | VibeExportSource | CrushSqliteExportSource | CursorTranscriptExportSource | CursorCliExportSource | CursorEditorExportSource | RemoteExportSource
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function pageOffset(binding: string, cursor?: string): number {
  if (cursor === undefined) return 0
  try {
    if (cursor.length > 2048) throw new Error()
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (value.binding !== binding || !Number.isSafeInteger(value.offset) || value.offset < 0) throw new Error()
    return value.offset
  } catch { throw new Error('invalid or stale export cursor') }
}
function pageCursor(binding: string, offset: number): string {
  return Buffer.from(JSON.stringify({ binding, offset })).toString('base64url')
}
function validLimit(limit: number, max = 100): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > max) throw new Error('invalid limit')
}

// Resolve existing ancestors even for an offline/unavailable leaf directory.
function canonical(path: string): string {
  const suffix: string[] = []
  let current = resolve(path)
  for (;;) {
    try { return join(realpathSync(current), ...suffix) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('unsafe configured source path')
      if (dirname(current) === current) throw new Error('unsafe configured source path')
      suffix.unshift(basename(current)); current = dirname(current)
    }
  }
}
function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep)
}

export class ExportService {
  private readonly archive: ArchiveStore
  private readonly grants: Map<string, Set<string>>
  private readonly configured: Map<string, ExportSource>
  private readonly grok: GrokDependencies

  constructor(root: string, grants: Readonly<Record<string, readonly string[]>>, sources: Readonly<Record<string, ExportSource>>, grok: GrokDependencies = {}) {
    this.grok = grok
    this.archive = new ArchiveStore(root, grants)
    this.grants = new Map(Object.entries(grants).map(([id, projects]) => [id, new Set(projects)]))
    const archivePath = canonical(root)
    this.configured = new Map(Object.entries(sources).map(([id, value]): [string, ExportSource] => {
      if (!('root' in value)) return [id, { ...value }]
      const sourcePath = canonical(value.root)
      if (within(archivePath, sourcePath) || within(sourcePath, archivePath)) throw new Error('archive and source roots must not overlap')
      return [id, { ...value, root: resolve(value.root) }]
    }))
  }

  private authorize(principal: string, project: string): void {
    if (!this.grants.get(principal)?.has(project)) throw new Error('forbidden')
  }

  private source(principal: string, project: string, id: string) {
    this.authorize(principal, project)
    const source = this.configured.get(id)
    if (!source || source.project !== project) throw new Error('forbidden')
    return { source, key: `${id}:${hash(source)}` }
  }

  /** Resolve the same configured physical source identity used by the legacy exporter. */
  configuredSource(principal: string, project: string, id: string) {
    return this.source(principal, project, id)
  }

  permitsCatalogScope(principal: string, project: string, key: string): boolean {
    try {
      this.authorize(principal, project)
      return [...this.configured].some(([id, source]) => source.project === project && `${id}:${hash(source)}` === key)
    } catch { return false }
  }

  sources(principal: string, project: string) {
    this.authorize(principal, project)
    return [...this.configured].filter(([, source]) => source.project === project).map(([id, source]) => ({
      id, kind: source.kind, history: source.kind !== 'cline-classic' && source.kind !== 'cline-sdk', attachments: source.kind === 'grok-bot', verification: source.kind==='omp'?'pinned-first-party-schema-synthetic-fixture':'root' in source ? 'native-format-fixture' : 'protocol-fixture',
    }))
  }

  run(principal: string, project: string, id: string, limit = 5, cursor?: string) {
    const { source, key } = this.source(principal, project, id)
    validLimit(limit, 10)
    if (!('root' in source)) throw new Error('remote source requires asynchronous export')
    if (source.kind === 'goose' || source.kind === 'hermes' || source.kind === 'opencode') throw new Error('source requires asynchronous export')
    if (source.kind === 'cline-classic' || source.kind === 'cline-sdk') throw new Error('source requires versioned export')
    if (source.kind === 'omp') throw new Error('OMP source requires version 2 export')
    if (source.kind === 'grok-app-local' || source.kind === 'grok-build' || source.kind === 'kimi-code' || source.kind === 'qwen-code' || source.kind === 'copilot-cli' || source.kind === 'crush-show-json' || source.kind === 'vibe-legacy-folder' || source.kind === 'vibe-unified-generation' || source.kind === 'vibe-unified-log' || source.kind === 'crush-sqlite-snapshot' || source.kind === 'cursor-editor-jsonl' || source.kind === 'cursor-cli-sqlite' || source.kind === 'cursor-editor-sqlite') throw new Error('source requires versioned export')
    let files
    if (source.kind === 'gemini-cli') throw new Error('Gemini source requires version 2 export')
    try { files = nativeFiles(source.root, source.kind) } catch { throw new Error('source inventory unavailable or unsafe') }
    const binding = hash([project, key, files.map(({ relative, size, modified }) => [relative, size, modified])])
    const offset = pageOffset(binding, cursor)
    const exported: { id: string; messageCount: number }[] = []
    const errors: { file: string; code: string }[] = []
    for (const file of files.slice(offset, offset + limit)) {
      let conversation
      try { conversation = readNative(source.root, file.path, source.kind) } catch {
        errors.push({ file: file.relative, code: 'invalid_source' })
        continue
      }
      try {
        const saved = this.archive.save(principal, project, key, conversation, { messageSemantics: 'snapshot-retain' })
        exported.push({ id: saved.id, messageCount: saved.messages.length })
      } catch {
        errors.push({ file: file.relative, code: 'archive_write_failed' })
      }
    }
    return {
      exported, errors, filesTotal: files.length,
      nextCursor: offset + limit < files.length ? pageCursor(binding, offset + limit) : null,
      scope: 'local_history_text_and_raw_records', attachments: false,
    }
  }

  async exportPage(principal: string, project: string, id: string, limit = 5, cursor?: string, textOnly = false, signal?: AbortSignal) {
    const { source, key } = this.source(principal, project, id)
    validLimit(limit, 10)
    if ('root' in source && (source.kind === 'cline-classic' || source.kind === 'cline-sdk')) throw new Error('source requires versioned export')
    if ('root' in source && source.kind === 'gemini-cli') throw new Error('Gemini source requires version 2 export')
    if ('root' in source && source.kind === 'omp') throw new Error('OMP source requires version 2 export')
    if ('root' in source && source.kind === 'grok-app-local') throw new Error('Grok App source requires version 2 export')
    if ('root' in source && (source.kind === 'goose' || source.kind === 'hermes' || source.kind === 'opencode')) {
      const page = source.kind === 'goose' ? await goosePage(source.root, key, limit, cursor, { signal, format: source.gooseFormat }) : source.kind === 'opencode' ? await opencodePage(source.root, key, limit, cursor, { signal, databaseName: source.databaseName }) : await hermesPage(source.root, key, limit, cursor, { signal })
      const exported: { id: string; messageCount: number }[] = []
      const errors: { file: string; code: string }[] = [...page.errors]
      for (const conversation of page.conversations) {
        if (signal?.aborted) throw new Error('native export cancelled')
        try {
          const saved = this.archive.save(principal, project, key, conversation, { messageSemantics: 'snapshot-retain' })
          exported.push({ id: saved.id, messageCount: saved.messages.length })
        } catch { errors.push({ file: conversation.id, code: 'archive_write_failed' }) }
      }
      return { exported, errors, filesTotal: page.total, nextCursor: page.nextCursor, scope: 'local_history_text_and_raw_records',
        attachments: { supported: false, requested: !textOnly, downloaded: 0, failed: 0 } }
    }
    if ('root' in source) {
      const value = this.run(principal, project, id, limit, cursor)
      return { ...value, attachments: { supported: false, requested: !textOnly, downloaded: 0, failed: 0 } }
    }
    return exportRemote(this.archive, principal, project, key, source, limit, cursor, textOnly, this.grok, signal)
  }

  list(principal: string, project: string, id: string, limit = 20, cursor?: string) {
    const { key } = this.source(principal, project, id)
    return this.archive.list(principal, project, key, limit, cursor)
  }

  read(principal: string, project: string, source: string, id: string, limit = 20, cursor?: string) {
    const { key } = this.source(principal, project, source)
    validLimit(limit)
    const conversation = this.archive.read(principal, project, key, id)
    const binding = hash([project, key, id, conversation])
    const offset = pageOffset(binding, cursor)
    // Raw records remain in the local archive. Tool reads return bounded text pages.
    const membership = conversation.sourceMessageIds === undefined ? undefined : new Set(conversation.sourceMessageIds)
    const messages = []
    let bytes = 0
    for (const { raw: _, ...record } of conversation.messages.slice(offset, offset + limit)) {
      const message = { ...record, ...(membership === undefined ? {} : { inLatestSource: membership.has(record.id) }) }
      const size = Buffer.byteLength(JSON.stringify(message))
      if (bytes + size > 262_144) {
        if (!messages.length) throw new Error('message exceeds tool result limit; inspect local archive')
        break
      }
      messages.push(message); bytes += size
    }
    return { id, title: conversation.title, messages, messageCount: conversation.messages.length,
      ...(membership === undefined ? {} : { sourceMessageCount: membership.size, retainedMessageCount: conversation.messages.length - membership.size }),
      nextCursor: offset + messages.length < conversation.messages.length ? pageCursor(binding, offset + messages.length) : null }
  }

  search(principal: string, project: string, source: string, query: string, limit = 20, cursor?: string) {
    const { key } = this.source(principal, project, source)
    const page = this.archive.search(principal, project, key, query, limit, cursor)
    const matches = page.matches.map(({ conversationId, message: { raw: _, ...message }, ...membership }) => ({ conversationId, message, ...membership }))
    if (Buffer.byteLength(JSON.stringify(matches)) > 262_144) throw new Error('search page exceeds tool result limit; reduce limit or inspect local archive')
    return { matches, nextCursor: page.nextCursor }
  }
}
