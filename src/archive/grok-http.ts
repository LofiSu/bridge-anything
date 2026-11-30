import { setTimeout as delay } from 'node:timers/promises'
import { clean, type ArchiveConversation } from './store.ts'

export type GrokRecord = Record<string, unknown>
export function grokObject(value: unknown): GrokRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid Grok response')
  return value as GrokRecord
}
export function grokArray(value: unknown, max = 10_000): GrokRecord[] {
  if (!Array.isArray(value) || value.length > max) throw new Error('invalid or oversized Grok response list')
  return value.map(grokObject)
}
export function grokId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value)) throw new Error('invalid Grok source identifier')
  return value
}
export function grokTime(value: unknown, unit: 'auto' | 'milliseconds' = 'auto'): string | null {
  if (value == null) return null
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('invalid Grok timestamp')
  const decimal = typeof value === 'string' && /^\d{1,16}$/.test(value)
  const parsed = decimal ? Number(value) : value
  if (decimal && !Number.isSafeInteger(parsed)) throw new Error('invalid Grok timestamp')
  const numeric = typeof parsed === 'number' && unit === 'auto' && parsed > 0 && parsed < 1e12 ? parsed * 1000 : parsed
  const date = new Date(numeric)
  if (!Number.isFinite(date.getTime())) throw new Error('invalid Grok timestamp')
  return typeof value === 'string' && !decimal ? value : date.toISOString()
}
export function grokCookie(value: string | undefined): string {
  const fail = () => { throw new Error('Grok cookie configuration missing or invalid') }
  if (!value || value.length > 8192 || /[^\x20-\x7e]/.test(value)) return fail()
  const pairs = new Map<string, string>()
  for (const part of value.split(';')) {
    const match = /^\s*(sso|sso-rw)=([A-Za-z0-9._~%+-]+)\s*$/.exec(part)
    if (!match || pairs.has(match[1])) return fail()
    pairs.set(match[1], match[2])
  }
  if (!pairs.has('sso')) return fail()
  return [...pairs].map(([name, item]) => `${name}=${item}`).join('; ')
}

export const grokUserAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const maxResponse = 8 * 1024 * 1024
export class GrokHttp {
  private readonly cookie: string
  private readonly request: typeof fetch
  private readonly pause: (ms: number) => Promise<unknown>
  private readonly signal: AbortSignal

  constructor(cookie: string, request: typeof fetch = fetch, pause: (ms: number) => Promise<unknown> = delay, signal = AbortSignal.timeout(60_000)) {
    this.cookie = grokCookie(cookie)
    this.request = request
    this.pause = pause
    this.signal = signal
  }

  async json(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<GrokRecord> {
    const url = new URL(path, 'https://grok.com')
    const list = url.pathname === '/rest/app-chat/conversations' && method === 'GET'
    const nodes = /^\/rest\/app-chat\/conversations\/[A-Za-z0-9_-]+\/response-node$/.test(url.pathname) && method === 'GET'
    const responses = /^\/rest\/app-chat\/conversations\/[A-Za-z0-9_-]+\/load-responses$/.test(url.pathname) && method === 'POST'
    if (!path.startsWith('/') || path.startsWith('//') || /[\r\n]/.test(path) || url.origin !== 'https://grok.com' || url.username || url.password || url.hash || (!list && !nodes && !responses)) {
      throw new Error('Grok read request not allowed')
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      if (this.signal.aborted) throw new Error('Grok HTTP operation aborted')
      let response
      try {
        response = await this.request(url.href, {
          method, redirect: 'manual', signal: AbortSignal.any([this.signal, AbortSignal.timeout(15_000)]),
          headers: { Cookie: this.cookie, 'User-Agent': grokUserAgent, Accept: 'application/json', 'Content-Type': 'application/json', Origin: 'https://grok.com', Referer: 'https://grok.com/' },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      } catch {
        if (attempt === 3 || this.signal.aborted) throw new Error('Grok HTTP transport failed')
        await this.pause(250 * 2 ** attempt); continue
      }
      if (response.status === 429 || response.status >= 500) {
        await response.body?.cancel().catch(() => {})
        if (attempt < 3) { await this.pause(250 * 2 ** attempt); continue }
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {})
        throw new Error(`Grok HTTP request failed (${response.status})`)
      }
      if (Number(response.headers.get('content-length')) > maxResponse) {
        await response.body?.cancel().catch(() => {}); throw new Error('Grok response size limit exceeded')
      }
      const reader = response.body?.getReader()
      if (!reader) throw new Error('invalid Grok response body')
      const parts: Uint8Array[] = []
      let size = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.length
          if (size > maxResponse) throw new Error('Grok response size limit exceeded')
          parts.push(value)
        }
      } catch (error) {
        if (error instanceof Error && error.message === 'Grok response size limit exceeded') throw error
        throw new Error('Grok response body read failed')
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
      try { return grokObject(JSON.parse(Buffer.concat(parts).toString('utf8'))) } catch { throw new Error('invalid Grok JSON response') }
    }
    throw new Error('Grok HTTP retries exhausted')
  }
}

export class GrokChatReader {
  private readonly http: GrokHttp
  constructor(http: GrokHttp) { this.http = http }

  async list(limit: number, cursor?: string) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200 || (cursor !== undefined && cursor.length > 1024)) throw new Error('invalid Grok page request')
    const query = new URLSearchParams({ pageSize: String(limit), limit: String(limit) })
    if (cursor) query.set('nextCursor', cursor)
    const data = await this.http.json(`/rest/app-chat/conversations?${query}`)
    const items = grokArray(data.conversations, limit)
    const nextCursor = data.nextCursor == null || data.nextCursor === '' ? null : String(data.nextCursor)
    if (nextCursor && (!items.length || nextCursor === cursor || nextCursor.length > 1024)) throw new Error('invalid Grok pagination cursor')
    for (const item of items) grokId(item.conversationId)
    return { items, nextCursor }
  }

  async read(item: GrokRecord): Promise<ArchiveConversation> {
    const id = grokId(item.conversationId)
    const nodesPayload = await this.http.json(`/rest/app-chat/conversations/${id}/response-node?includeThreads=true`)
    const nodes = grokArray(nodesPayload.responseNodes)
    const ids = [...new Set(nodes.map(node => grokId(node.responseId)))]
    const responses: GrokRecord[] = []
    let historyBytes = Buffer.byteLength(JSON.stringify([item, nodesPayload]))
    if (historyBytes > maxResponse) throw new Error('Grok history size limit exceeded')
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = ids.slice(offset, offset + 50)
      const data = await this.http.json(`/rest/app-chat/conversations/${id}/load-responses`, 'POST', { responseIds: batch })
      const got = grokArray(data.responses, 50)
      historyBytes += Buffer.byteLength(JSON.stringify(got))
      if (historyBytes > maxResponse) throw new Error('Grok history size limit exceeded')
      const byId = new Map(got.map(response => [grokId(response.responseId), response]))
      if (byId.size !== got.length || got.length !== batch.length || batch.some(id => !byId.has(id))) throw new Error('incomplete Grok response batch')
      responses.push(...batch.map(id => byId.get(id)!))
    }
    return {
      id, title: typeof item.title === 'string' ? item.title : id,
      messages: responses.map(response => ({
        id: grokId(response.responseId), role: response.sender === 'human' ? 'user' : String(response.sender ?? 'assistant'),
        content: typeof response.message === 'string' ? response.message : JSON.stringify(clean(response.message ?? '')),
        timestamp: grokTime(response.createTime), raw: response,
      })), raw: { format: 'grok-chat', conversation: item, responseNodes: nodes, responses, attachmentsDownloaded: false },
    }
  }
}
