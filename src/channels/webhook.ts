import { createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Bridge } from '../core/bridge.ts'

export interface WebhookRoute {
  sender: string
  project: string
  target?: string
  secret: string
}

const maxBytes = 128 * 1024

class WebhookError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function receiveWebhook(
  bridge: Bridge, route: WebhookRoute, bytes: Buffer,
  id: string, timestamp: string, signature: string, now = Math.floor(Date.now() / 1000),
) {
  if (bytes.length > maxBytes) throw new WebhookError(413, 'webhook body too large')
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new WebhookError(400, 'invalid delivery ID')
  if (!/^\d{10}$/.test(timestamp) || Math.abs(now - Number(timestamp)) > 300) {
    throw new WebhookError(401, 'invalid webhook timestamp')
  }
  const expected = createHmac('sha256', route.secret).update(`${timestamp}.${id}.`).update(bytes).digest()
  if (!/^[0-9a-f]{64}$/i.test(signature) || !timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
    throw new WebhookError(401, 'invalid webhook signature')
  }
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes))?.body
  } catch {
    throw new WebhookError(400, 'invalid webhook JSON')
  }
  if (typeof body !== 'string' || !body.trim() || Buffer.byteLength(body) > 65_536) {
    throw new WebhookError(400, 'invalid webhook message')
  }
  return bridge.send(route.sender, route.project, route.target, body, `webhook:${id}`)
}

export async function handleWebhook(bridge: Bridge, route: WebhookRoute, req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST' }).end()
    return
  }
  const header = (key: string) => {
    const value = req.headers[key]
    return typeof value === 'string' ? value : ''
  }
  try {
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      length += chunk.length
      if (length > maxBytes) throw new WebhookError(413, 'webhook body too large')
      chunks.push(chunk)
    }
    const message = receiveWebhook(bridge, route, Buffer.concat(chunks),
      header('x-bridge-delivery'), header('x-bridge-timestamp'), header('x-bridge-signature'))
    res.writeHead(202, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: message.id }))
  } catch (error) {
    const status = error instanceof WebhookError ? error.status
      : error instanceof Error && error.message === 'idempotency conflict' ? 409 : 500
    res.writeHead(status, { Connection: 'close' }).end()
  }
}
