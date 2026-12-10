import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { handleWebhook, type WebhookRoute } from '../channels/webhook.ts'
import type { OAuthResource } from './oauth.ts'
import type { Bridge } from '../core/bridge.ts'
import type { ExportService } from '../archive/export.ts'
import type { ExportV2Service } from '../archive/export-v2.ts'
import type { SoftwareService } from '../software/service.ts'
import { createMcpServer } from './server.ts'

const digest = (token: string) => createHash('sha256').update(token).digest()

export async function startHttp(bridge: Bridge, credentials: ReadonlyMap<string, string>, port: number, webhooks: ReadonlyMap<string, WebhookRoute> = new Map(), oauth?: OAuthResource, archive?: ExportService, archiveV2?: ExportV2Service, software?: SoftwareService) {
  const entries = [...credentials].map(([token, principal]) => ({ digest: digest(token), principal }))
  type Session = { principal: string; mcp: ReturnType<typeof createMcpServer>; transport: StreamableHTTPServerTransport; lastUsed: number }
  const sessions = new Map<string, Session>()
  const activeSessions = new Set<Session>()
  const release = (session: Session) => {
    const id = session.transport.sessionId
    if (id && sessions.get(id) === session) sessions.delete(id)
    activeSessions.delete(session)
    void session.mcp.close().catch(() => {})
  }
  const http = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    const host = `127.0.0.1:${(http.address() as AddressInfo).port}`
    const origin = req.headers.origin
    if (req.headers.host !== host || (origin && origin !== `http://${host}` && origin !== oauth?.origin)) {
      res.writeHead(403).end()
      return
    }
    if (oauth && req.method === 'GET' && req.url === oauth.metadataPath) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(oauth.metadata))
      return
    }
    const webhook = req.url?.startsWith('/webhooks/') ? webhooks.get(req.url.slice('/webhooks/'.length)) : undefined
    if (webhook) {
      await handleWebhook(bridge, webhook, req, res)
      return
    }
    if (req.url !== '/mcp') {
      res.writeHead(404).end()
      return
    }
    const token = /^Bearer ([^\s,]+)$/i.exec(req.headers.authorization ?? '')?.[1]
    let principal: string | undefined
    if (token) {
      const candidate = digest(token)
      for (const entry of entries) {
        if (timingSafeEqual(candidate, entry.digest)) principal = entry.principal
      }
    }
    if (!principal && token && oauth) principal = await oauth.resolve(token)
    if (!principal) {
      const challenge = oauth ? `Bearer resource_metadata="${oauth.metadataUrl}"` : 'Bearer'
      res.writeHead(401, { 'WWW-Authenticate': challenge }).end()
      return
    }
    let created: Session | undefined
    try {
      if (software) {
        const supplied = req.headers['mcp-session-id']
        if (supplied !== undefined && typeof supplied !== 'string') { res.writeHead(400).end(); return }
        let session = supplied ? sessions.get(supplied) : undefined
        if (supplied && (!session || session.principal !== principal)) { res.writeHead(404).end(); return }
        if (!session) {
          for (const [id, stale] of sessions) if (Date.now() - stale.lastUsed > 1_800_000) {
            sessions.delete(id); release(stale)
          }
          const principalSessions = [...activeSessions].filter(value => value.principal === principal).length
          if (principalSessions >= 8 || req.method !== 'POST') { res.writeHead(principalSessions >= 8 ? 503 : 400).end(); return }
          const mcp = createMcpServer(bridge, principal, archive, archiveV2, software)
          const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true, sessionIdGenerator: randomUUID })
          created = { principal, mcp, transport, lastUsed: Date.now() }
          activeSessions.add(created)
          await mcp.connect(transport)
          session = created
        }
        const active = session
        active.lastUsed = Date.now()
        res.once('close', () => {
          if (!res.writableEnded) {
            release(active)
          }
        })
        await active.transport.handleRequest(req, res)
        const id = active.transport.sessionId
        if (!supplied) {
          if (id && activeSessions.has(active)) sessions.set(id, active)
          else release(active)
        } else if (req.method === 'DELETE') {
          release(active)
        }
        return
      }
      const mcp = createMcpServer(bridge, principal, archive, archiveV2)
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true })
      res.once('close', () => { void mcp.close().catch(() => {}) })
      await mcp.connect(transport)
      await transport.handleRequest(req, res)
    } catch {
      if (created) release(created)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  })
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(port, '127.0.0.1', resolve)
  })
  return {
    port: (http.address() as AddressInfo).port,
    close: async () => {
      await Promise.allSettled([...activeSessions].map(session => session.mcp.close()))
      sessions.clear()
      activeSessions.clear()
      await new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve()))
    },
  }
}
