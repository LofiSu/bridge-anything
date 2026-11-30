import WebSocket, { type ClientOptions } from 'ws'
import { grokArray, grokCookie, grokId, grokObject, grokTime, grokUserAgent, type GrokRecord } from './grok-http.ts'
import { clean, type ArchiveConversation } from './store.ts'

export type GrokSocketFactory = (url: string, options: ClientOptions) => WebSocket
interface Pending { resolve: (value: GrokRecord) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

export class GrokBotRpc {
  private readonly socket: WebSocket
  private readonly ready: Promise<void>
  private readonly signal: AbortSignal
  private readonly timeoutMs: number
  private readonly pending = new Map<number, Pending>()
  private nextId = 0
  private closed = false
  private readyResolve!: () => void
  private readyReject!: (error: Error) => void
  private readonly greetingTimer: ReturnType<typeof setTimeout>
  private greeted = false
  private readonly abort = () => this.fail('Grok Bot operation aborted')

  constructor(cookie: string, factory: GrokSocketFactory = (url, options) => new WebSocket(url, options), timeoutMs = 15_000, signal = AbortSignal.timeout(60_000)) {
    const header = grokCookie(cookie)
    this.timeoutMs = timeoutMs
    this.signal = signal
    this.ready = new Promise((resolve, reject) => { this.readyResolve = resolve; this.readyReject = reject })
    // Keep an observed rejection even if connection failure precedes the caller's first RPC.
    void this.ready.catch(() => {})
    this.socket = factory('wss://grok.com/ws/bot/', {
      headers: { Cookie: header, Origin: 'https://grok.com', 'User-Agent': grokUserAgent },
      followRedirects: false, handshakeTimeout: timeoutMs, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false,
    })
    this.greetingTimer = setTimeout(() => this.fail('Grok Bot greeting timed out'), timeoutMs)
    this.socket.on('open', () => this.socket.send(JSON.stringify({ protocol_version: '1.0.0', kind: 'bot_client', capabilities: [] })))
    this.socket.on('message', raw => {
      let value
      try { value = grokObject(JSON.parse(raw.toString())) } catch { this.fail('invalid Grok Bot response'); return }
      if (!this.greeted) {
        this.greeted = true; clearTimeout(this.greetingTimer); this.readyResolve(); return
      }
      const pending = typeof value.id === 'number' ? this.pending.get(value.id) : undefined
      if (!pending) return
      this.pending.delete(value.id as number); clearTimeout(pending.timer)
      if (value.error !== undefined) { pending.reject(new Error('Grok Bot RPC failed')); return }
      try { pending.resolve(grokObject(value.result)) } catch { pending.reject(new Error('invalid Grok Bot result')) }
    })
    this.socket.on('error', () => this.fail('Grok Bot transport failed'))
    this.socket.on('close', () => this.fail('Grok Bot connection closed'))
    signal.addEventListener('abort', this.abort, { once: true })
    if (signal.aborted) this.abort()
  }

  private fail(message: string): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.greetingTimer)
    this.signal.removeEventListener('abort', this.abort)
    const error = new Error(message)
    this.readyReject(error)
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
    this.pending.clear()
    this.socket.terminate()
  }

  async call(method: string, params: GrokRecord): Promise<GrokRecord> {
    if (!['bot.roster', 'bot.transcript.offbox', 'bot.command'].includes(method) || (method === 'bot.command' && params.name !== 'readAttachmentChunk')) throw new Error('Grok Bot method not allowed')
    await this.ready
    if (this.closed) throw new Error('Grok Bot connection closed')
    if (this.pending.size) throw new Error('Grok Bot RPC already in progress')
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail('Grok Bot RPC timed out'), this.timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }), error => { if (error) this.fail('Grok Bot transport failed') })
    })
  }
  close(): void { this.fail('Grok Bot connection closed') }
}

export interface GrokAttachment { id: string; messageId: string; path: string; fileName: string }
function base64(value: unknown, allowEmpty = false): Buffer {
  if (typeof value !== 'string' || (!value.length && !allowEmpty) || value.length > 8 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw new Error('invalid Grok Bot body bytes')
  const bytes = Buffer.from(value, 'base64')
  if (bytes.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) throw new Error('invalid Grok Bot body bytes')
  return bytes
}

function sequence(value: unknown): bigint {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value)
  if (typeof value === 'string' && /^\d{1,20}$/.test(value)) return BigInt(value)
  throw new Error('invalid Grok Bot entry sequence')
}

export class GrokBotReader {
  private readonly rpc: GrokBotRpc
  constructor(rpc: GrokBotRpc) { this.rpc = rpc }
  async roster(): Promise<GrokRecord[]> {
    const value = await this.rpc.call('bot.roster', {})
    const agents = grokArray(value.agents, 1000)
    for (const agent of agents) grokId(agent.agentId)
    if (new Set(agents.map(agent => agent.agentId)).size !== agents.length) throw new Error('duplicate Grok Bot roster ID')
    return agents
  }

  async read(agent: GrokRecord): Promise<{ conversation: ArchiveConversation; attachments: GrokAttachment[]; unavailableAttachments: number }> {
    const agentId = grokId(agent.agentId)
    const entries: GrokRecord[] = []
    let historyBytes = Buffer.byteLength(JSON.stringify(agent))
    const seen = new Set<string>()
    let cursor: string | undefined
    for (let page = 0; ; page++) {
      if (page >= 1000 || entries.length > 10_000) throw new Error('Grok Bot history limit exceeded')
      const result = await this.rpc.call('bot.transcript.offbox', { agentId, ...(cursor ? { cursor } : {}) })
      const batch = grokArray(result.entries)
      historyBytes += Buffer.byteLength(JSON.stringify(batch))
      if (historyBytes > 8 * 1024 * 1024) throw new Error('Grok Bot history size limit exceeded')
      entries.push(...batch)
      if (entries.length > 10_000) throw new Error('Grok Bot history limit exceeded')
      const next = result.nextCursor
      if (next == null || next === '') break
      if (!batch.length || typeof next !== 'string' || next.length > 1024 || seen.has(next)) throw new Error('invalid Grok Bot pagination cursor')
      seen.add(next); cursor = next
    }
    for (const entry of entries) sequence(entry.seq)
    entries.sort((a, b) => sequence(a.seq) < sequence(b.seq) ? -1 : sequence(a.seq) > sequence(b.seq) ? 1 : 0)
    const messages: ArchiveConversation['messages'] = []
    const attachments: GrokAttachment[] = []
    const decoded: GrokRecord[] = []
    let unavailableAttachments = 0
    const ids = new Set<string>()
    for (const entry of entries) {
      let body: GrokRecord
      try { body = grokObject(JSON.parse(base64(entry.body).toString('utf8'))) } catch { throw new Error('invalid Grok Bot entry body') }
      // Filtering must precede projection, and encoded raw must describe the same
      // filtered object. Preserve original bytes only when no value was changed.
      const filtered = grokObject(clean(body))
      const changed = JSON.stringify(filtered) !== JSON.stringify(body)
      body = filtered
      const raw = { ...entry, ...(changed ? {
        body: Buffer.from(JSON.stringify(body)).toString('base64'), originalBytesRetained: false,
      } : {}), decodedBody: body }
      decoded.push(raw)
      const id = typeof entry.entryId === 'string' && entry.entryId ? entry.entryId : `derived:${agentId}:${sequence(entry.seq)}`
      if (ids.has(id)) throw new Error('duplicate Grok Bot entry ID')
      ids.add(id)
      let role = 'event'
      let content = ''
      let attachmentPath: unknown
      let fileName: unknown
      let expectsAttachment = entry.entryKind === 'user-attachment'
      if (entry.entryKind === 'message') {
        role = typeof body.role === 'string' ? body.role.toLowerCase() : 'unknown'
        content = typeof body.content === 'string' && body.content ? body.content : JSON.stringify(body.richText ?? body.content ?? '')
      } else if (entry.entryKind === 'send-message') {
        role = 'assistant'
        const message = grokObject(body.message)
        content = typeof message.content === 'string' ? message.content : JSON.stringify(message)
        if (message.type === 'attachment') {
          expectsAttachment = true
          const a = message.attachment && typeof message.attachment === 'object' ? grokObject(message.attachment) : message
          fileName = a.file_name ?? message.file_name
          if (typeof a.url === 'string' && a.url.startsWith('file://')) attachmentPath = a.url.slice(7)
          else attachmentPath = a.source_path
        }
      } else if (entry.entryKind === 'user-attachment') {
        role = 'user'; attachmentPath = body.file_path; fileName = body.file_name
        content = `[attachment] ${typeof fileName === 'string' ? fileName : ''}`
      } else { content = JSON.stringify(body) }
      if (typeof attachmentPath === 'string' && attachmentPath.length && attachmentPath.length <= 4096 && !/[\r\n\x00]/.test(attachmentPath)) {
        attachments.push({ id, messageId: id, path: attachmentPath, fileName: typeof fileName === 'string' ? fileName : 'attachment' })
      }
      else if (expectsAttachment) unavailableAttachments++
      messages.push({ id, role, content, timestamp: grokTime(body.timestampMs, 'milliseconds'), raw })
    }
    return { conversation: { id: agentId, title: typeof agent.name === 'string' ? agent.name : agentId, messages,
      raw: { format: 'grok-bot', agent, entries: decoded, attachmentReferences: attachments } }, attachments, unavailableAttachments }
  }

  async chunk(agentId: string, path: string, offset: number, length: number): Promise<{ totalSize: number; bytes: Buffer }> {
    grokId(agentId)
    if (!path || path.length > 4096 || /[\r\n\x00]/.test(path) || !Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(length) || length < 1 || length > 4 * 1024 * 1024) throw new Error('invalid Grok attachment range')
    const result = await this.rpc.call('bot.command', { agentId, name: 'readAttachmentChunk', args: { path, offset, length } })
    const bytes = base64(result.bytesBase64, true)
    if (!Number.isSafeInteger(result.totalSize) || Number(result.totalSize) < 0 || (!bytes.length && result.totalSize !== 0) || bytes.length > length || offset + bytes.length > Number(result.totalSize)) throw new Error('invalid Grok attachment chunk')
    return { totalSize: Number(result.totalSize), bytes }
  }
}
