import { createHash } from 'node:crypto'
import { GrokChatReader, GrokHttp, grokCookie } from './grok-http.ts'
import { GrokBotReader, GrokBotRpc } from './grok-bot.ts'
import type { ArchiveStore } from './store.ts'

export interface RemoteExportSource {
  project: string; kind: 'grok-chat' | 'grok-bot'; account: string; cookieEnv: string
}
export interface GrokDependencies {
  historyTimeoutMs?: number
  chat?: (cookie: string, signal: AbortSignal) => GrokChatReader
  bot?: (cookie: string, signal: AbortSignal) => { rpc: GrokBotRpc; reader: GrokBotReader }
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function decode(cursor: string | undefined, binding: string): Record<string, unknown> {
  if (!cursor) return {}
  try {
    if (cursor.length > 2048) throw new Error()
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (!value || value.binding !== binding) throw new Error()
    return value
  } catch { throw new Error('invalid or stale export cursor') }
}
function encode(value: object): string {
  const result = Buffer.from(JSON.stringify(value)).toString('base64url')
  if (result.length > 2048) throw new Error('Grok pagination cursor size limit exceeded')
  return result
}

export async function exportRemote(
  archive: ArchiveStore, principal: string, project: string, key: string,
  source: RemoteExportSource, limit: number, cursor: string | undefined, textOnly: boolean, dependencies: GrokDependencies, operationSignal?: AbortSignal,
) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(source.cookieEnv) || !source.account || source.account.length > 256) throw new Error('invalid Grok source configuration')
  const cookie = grokCookie(process.env[source.cookieEnv])
  // A fixed history deadline can consume every retry revalidating an attachment
  // prefix. Attachment-enabled Bot exports instead obey caller cancellation and
  // per-RPC timeouts; each history/file still has explicit count and byte limits.
  const historyDeadline = source.kind === 'grok-bot' && !textOnly ? undefined : AbortSignal.timeout(dependencies.historyTimeoutMs ?? 60_000)
  const signal = historyDeadline
    ? operationSignal ? AbortSignal.any([historyDeadline, operationSignal]) : historyDeadline
    : operationSignal ?? new AbortController().signal
  const exported: { id: string; messageCount: number }[] = []
  const errors: { id: string; code: string; count?: number }[] = []
  const attachments = { supported: source.kind === 'grok-bot', requested: !textOnly, downloaded: 0, failed: 0 }
  let nextCursor: string | null = null
  if (source.kind === 'grok-chat') {
    const binding = digest([project, key, 'grok-chat', textOnly])
    const state = decode(cursor, binding)
    if (state.remote !== undefined && (typeof state.remote !== 'string' || state.remote.length > 1024)) throw new Error('invalid export cursor')
    const hops = state.hops === undefined ? 0 : Number(state.hops)
    if (!Number.isInteger(hops) || hops < 0 || hops >= 1000) throw new Error('Grok pagination hop limit exceeded')
    const seen = state.seen === undefined ? [] : state.seen
    if (!Array.isArray(seen) || seen.length > 8 || seen.some(v => typeof v !== 'string' || !/^[a-f0-9]{32}$/.test(v))) throw new Error('invalid export cursor')
    const reader = dependencies.chat?.(cookie, signal) ?? new GrokChatReader(new GrokHttp(cookie, undefined, undefined, signal))
    const page = await reader.list(limit, state.remote as string | undefined)
    if (page.nextCursor) {
      const mark = digest(page.nextCursor).slice(0, 32)
      if (seen.includes(mark)) throw new Error('Grok pagination cursor loop')
      nextCursor = encode({ binding, remote: page.nextCursor, seen: [...seen, mark].slice(-8), hops: hops + 1 })
    }
    for (const item of page.items) {
      const id = String(item.conversationId)
      try {
        const conversation = await reader.read(item)
        const saved = archive.save(principal, project, key, { ...conversation, raw: { ...(conversation.raw as object), sourceAccount: source.account } })
        exported.push({ id: saved.id, messageCount: saved.messages.length })
      } catch { errors.push({ id, code: 'conversation_export_failed' }) }
    }
  } else {
    let rpc: GrokBotRpc | undefined
    try {
      const connection = dependencies.bot?.(cookie, signal)
      rpc = connection?.rpc ?? new GrokBotRpc(cookie, undefined, undefined, signal)
      const reader = connection?.reader ?? new GrokBotReader(rpc)
      const roster = await reader.roster()
      const binding = digest([project, key, roster, textOnly])
      const state = decode(cursor, binding)
      const offset = state.offset === undefined ? 0 : Number(state.offset)
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > roster.length) throw new Error('invalid export cursor')
      if (offset + limit < roster.length) nextCursor = encode({ binding, offset: offset + limit })
      for (const agent of roster.slice(offset, offset + limit)) {
        const id = String(agent.agentId)
        try {
          const result = await reader.read(agent)
          // Preserve text even if an attachment fails or the deadline interrupts it.
          result.conversation.raw = { ...(result.conversation.raw as object), sourceAccount: source.account }
          archive.save(principal, project, key, result.conversation)
          if (!textOnly) {
            if (result.unavailableAttachments) {
              errors.push({ id, code: 'attachment_reference_unavailable', count: result.unavailableAttachments })
              attachments.failed += result.unavailableAttachments
            }
            for (const reference of result.attachments) {
              if (signal.aborted) {
                const remaining = result.attachments.length - result.attachments.indexOf(reference)
                errors.push({ id, code: 'attachment_timeout', count: remaining }); attachments.failed += remaining; break
              }
              try {
                const value = await archive.attachment(principal, project, key, JSON.stringify([id, reference.id, reference.path]), (offset, length) => reader.chunk(id, reference.path, offset, length))
                const message = result.conversation.messages.find(message => message.id === reference.messageId)!
                message.attachments = [{ id: reference.id, fileName: reference.fileName, ...value }]
                attachments.downloaded++
              } catch { errors.push({ id: reference.id, code: 'attachment_export_failed' }); attachments.failed++ }
            }
          }
          const saved = archive.save(principal, project, key, result.conversation)
          exported.push({ id: saved.id, messageCount: saved.messages.length })
        } catch { errors.push({ id, code: 'conversation_export_failed' }) }
      }
    } finally { rpc?.close() }
  }
  return { exported, errors, nextCursor, scope: source.kind === 'grok-chat' ? 'grok_chat_history_and_raw_records' : 'grok_bot_history_and_attachment_references', attachments }
}
