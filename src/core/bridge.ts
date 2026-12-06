import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { migrateAudit, readAudit } from './audit.ts'
import { Tasks } from '../tasks/tasks.ts'

interface Route {
  project: string
  principal?: string
  target: string
}

interface Message {
  id: string
  conversation: string
  project: string
  sender: string
  recipient: string
  body: string
}

interface Memory {
  project: string
  key: string
  value: string
  author: string
  version: number
}

export class Bridge {
  private readonly db: DatabaseSync
  readonly tasks: Tasks
  private readonly projects: Map<string, ReadonlySet<string>>

  private readonly taskTargets: ReadonlySet<string>

  private readonly routes = new Map<string, string>()

  constructor(
    path: string,
    grants: Readonly<Record<string, readonly string[]>>,
    taskTargets: readonly string[] = [],
    routes: readonly Route[] = [],
  ) {
    this.taskTargets = new Set(taskTargets)
    this.projects = new Map(Object.entries(grants).map(([id, projects]) => [id, new Set(projects)]))
    for (const route of routes) {
      this.authorize(route.target, route.project)
      if (route.principal !== undefined) this.authorize(route.principal, route.project)
      const key = JSON.stringify([route.project, route.principal])
      if (this.routes.has(key)) throw new Error('duplicate route')
      this.routes.set(key, route.target)
    }
    this.db = new DatabaseSync(path)
    try {
      this.db.exec('PRAGMA busy_timeout = 5000')
      enableWal(this.db)
      this.db.exec('BEGIN IMMEDIATE')
      const version = this.db.prepare('PRAGMA user_version').get()?.user_version
      if (version === 0) {
        this.db.exec(`
          CREATE TABLE messages (
            sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, conversation TEXT NOT NULL,
            project TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, body TEXT NOT NULL,
            operation TEXT NOT NULL, request_key TEXT NOT NULL, request_body TEXT NOT NULL,
            acknowledged INTEGER NOT NULL DEFAULT 0, UNIQUE(sender, operation, request_key)
          );
          CREATE INDEX mailbox ON messages(recipient, project, acknowledged, sequence);
          CREATE TABLE memory (
            project TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
            author TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY(project, key)
          );
          PRAGMA user_version = 1;
        `)
      } else if (version !== 1 && version !== 2 && version !== 3 && version !== 4) {
        throw new Error('unsupported database version')
      }
      this.tasks = new Tasks(this.db)
      if (version === 0 || version === 1) migrateAudit(this.db)
      if (version !== 4) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS route_overrides (
            project TEXT NOT NULL, principal TEXT NOT NULL, target TEXT,
            version INTEGER NOT NULL, PRIMARY KEY(project, principal)
          );
          CREATE TRIGGER IF NOT EXISTS audit_route_insert AFTER INSERT ON route_overrides BEGIN
            INSERT INTO audit(actor, project, operation, object_id, outcome)
            VALUES (NEW.principal, NEW.project, 'route.set', NEW.principal,
                    CASE WHEN NEW.target IS NULL THEN 'cleared' ELSE 'selected' END);
          END;
          CREATE TRIGGER IF NOT EXISTS audit_route_update AFTER UPDATE ON route_overrides BEGIN
            INSERT INTO audit(actor, project, operation, object_id, outcome)
            VALUES (NEW.principal, NEW.project, 'route.set', NEW.principal,
                    CASE WHEN NEW.target IS NULL THEN 'cleared' ELSE 'selected' END);
          END;
          PRAGMA user_version = 4;
        `)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  audit(limit: number, after = 0) {
    validatePageSize(limit)
    return readAudit(this.db, limit, after)
  }

  close(): void {
    this.db.close()
  }

  private authorize(principal: string, project: string): void {
    if (!this.projects.get(principal)?.has(project)) throw new Error('forbidden')
  }

  targets(principal: string, project: string) {
    this.authorize(principal, project)
    return [...this.projects]
      .filter(([, projects]) => projects.has(project))
      .map(([id]) => ({ id, canDelegate: this.taskTargets.has(id) }))
  }

  currentTarget(principal: string, project: string) {
    this.authorize(principal, project)
    const row = this.db.prepare('SELECT target, version FROM route_overrides WHERE project = ? AND principal = ?')
      .get(project, principal) as { target: string | null; version: number } | undefined
    const configured = this.routes.get(JSON.stringify([project, principal]))
      ?? this.routes.get(JSON.stringify([project, undefined])) ?? null
    const target = row?.target ?? configured
    return { project, principal, target, version: row?.version ?? 0, configured }
  }

  selectTarget(principal: string, project: string, target: string | null, expectedVersion: number) {
    this.authorize(principal, project)
    if (target !== null) this.authorize(target, project)
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new Error('invalid route version')
    const row = expectedVersion === 0
      ? this.db.prepare(`
          INSERT INTO route_overrides(project, principal, target, version) VALUES (?, ?, ?, 1)
          ON CONFLICT(project, principal) DO NOTHING RETURNING version
        `).get(project, principal, target)
      : this.db.prepare(`
          UPDATE route_overrides SET target = ?, version = version + 1
          WHERE project = ? AND principal = ? AND version = ? RETURNING version
        `).get(target, project, principal, expectedVersion)
    if (!row) throw new Error('route version conflict')
    return this.currentTarget(principal, project)
  }

  private destination(principal: string, project: string, explicit: string | undefined): string {
    this.authorize(principal, project)
    const target = explicit ?? this.currentTarget(principal, project).target
    if (!target) throw new Error('no target or default route')
    this.authorize(target, project)
    return target
  }

  delegate(principal: string, project: string, requested: string | undefined, prompt: string, key: string) {
    this.authorize(principal, project)
    validateText(key, 256)
    const prior = requested === undefined ? this.tasks.retryTarget(principal, project, key) : undefined
    const target = this.destination(principal, project, requested ?? prior)
    if (!this.taskTargets.has(target)) throw new Error('target does not support delegation')
    return this.tasks.enqueue(principal, project, target, prompt, key)
  }

  taskStatus(principal: string, id: string) {
    const task = this.tasks.get(principal, id)
    this.authorize(principal, task.project)
    return task
  }

  cancelTask(principal: string, id: string) {
    this.taskStatus(principal, id)
    return this.tasks.cancel(principal, id)
  }

  send(sender: string, project: string, requested: string | undefined, body: string, key: string): Message {
    this.authorize(sender, project)
    validateText(key, 256)
    const prior = requested === undefined ? this.db.prepare(`
      SELECT recipient FROM messages WHERE sender = ? AND project = ? AND operation = 'send' AND request_key = ?
    `).get(sender, project, key)?.recipient : undefined
    const recipient = this.destination(sender, project, requested ?? (typeof prior === 'string' ? prior : undefined))
    return this.deliver({ sender, project, recipient, body }, 'send', key)
  }

  private deliver(
    content: Omit<Message, 'id' | 'conversation'>,
    operation: 'send' | 'reply',
    key: string,
    parent?: Message,
  ): Message {
    const { sender, project, recipient, body } = content
    this.authorize(sender, project)
    this.authorize(recipient, project)
    validateText(key, 256)
    validateText(body, 65_536)
    const requestBody = JSON.stringify([project, recipient, body, parent?.id])
    const message = { id: randomUUID(), conversation: parent?.conversation ?? randomUUID(), ...content }
    const row = this.db.prepare(`
      INSERT INTO messages(id, conversation, project, sender, recipient, body, operation, request_key, request_body)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(sender, operation, request_key) DO NOTHING
      RETURNING id
    `).get(message.id, message.conversation, project, sender, recipient, body, operation, key, requestBody)
    if (row) return message
    const existing = this.db.prepare(`
      SELECT id, conversation, project, sender, recipient, body, request_body
      FROM messages WHERE sender = ? AND operation = ? AND request_key = ?
    `).get(sender, operation, key) as (Message & { request_body: string }) | undefined
    if (existing?.request_body !== requestBody) throw new Error('idempotency conflict')
    const { request_body: _, ...original } = existing
    return original
  }

  inbox(principal: string, project: string): Message[] {
    return this.inboxPage(principal, project, 100).messages
  }

  inboxPage(principal: string, project: string, limit: number, cursor?: string | null) {
    this.authorize(principal, project)
    validatePageSize(limit)
    let sequence = 0
    if (cursor != null) {
      const row = this.db.prepare(`
        SELECT sequence FROM messages WHERE id = ? AND recipient = ? AND project = ?
      `).get(cursor, principal, project)
      if (typeof row?.sequence !== 'number') throw new Error('invalid cursor')
      sequence = row.sequence
    }
    const rows = this.db.prepare(`
      SELECT id, conversation, project, sender, recipient, body FROM messages
      WHERE recipient = ? AND project = ? AND acknowledged = 0 AND sequence > ?
      ORDER BY sequence LIMIT ?
    `).all(principal, project, sequence, limit + 1)
    const messages = rows.slice(0, limit).map(row => ({ ...row }) as unknown as Message)
    return { messages, nextCursor: rows.length > limit ? messages[limit - 1].id : null }
  }

  private receive(principal: string, id: string): Message {
    const message = this.db.prepare(`
      SELECT id, conversation, project, sender, recipient, body FROM messages WHERE id = ? AND recipient = ?
    `).get(id, principal) as Message | undefined
    if (!message) throw new Error('forbidden')
    this.authorize(principal, message.project)
    return message
  }

  reply(principal: string, id: string, body: string, key: string): Message {
    const parent = this.receive(principal, id)
    return this.deliver(
      { project: parent.project, sender: principal, recipient: parent.sender, body }, 'reply', key, parent,
    )
  }

  conversationOriginKey(principal: string, replyId: string): string | undefined {
    const reply = this.receive(principal, replyId)
    const origin = this.db.prepare(`
      SELECT request_key FROM messages
      WHERE conversation = ? AND sender = ? AND project = ? AND operation = 'send'
    `).get(reply.conversation, principal, reply.project)
    return typeof origin?.request_key === 'string' ? origin.request_key : undefined
  }

  acknowledge(principal: string, id: string): void {
    this.receive(principal, id)
    this.db.prepare('UPDATE messages SET acknowledged = 1 WHERE id = ?').run(id)
  }

  getMemory(principal: string, project: string, key: string): Memory | undefined {
    this.authorize(principal, project)
    const result = this.db.prepare('SELECT * FROM memory WHERE project = ? AND key = ?').get(project, key)
    return result ? { ...result } as unknown as Memory : undefined
  }

  memoryPage(principal: string, project: string, limit: number, cursor?: string | null) {
    this.authorize(principal, project)
    validatePageSize(limit)
    const rows = this.db.prepare(`
      SELECT project, key, value, author, version FROM memory
      WHERE project = ? AND key > ? ORDER BY key LIMIT ?
    `).all(project, cursor ?? '', limit + 1)
    const entries = rows.slice(0, limit).map(row => ({ ...row }) as unknown as Memory)
    return { entries, nextCursor: rows.length > limit ? entries[limit - 1].key : null }
  }

  putMemory(principal: string, project: string, key: string, value: string, expected: number): Memory {
    this.authorize(principal, project)
    validateText(key, 256)
    validateText(value, 65_536)
    if (!Number.isSafeInteger(expected) || expected < 0) throw new Error('invalid expected version')
    const row = expected === 0
      ? this.db.prepare(`
          INSERT INTO memory(project, key, value, author, version) VALUES (?, ?, ?, ?, 1)
          ON CONFLICT(project, key) DO NOTHING RETURNING *
        `).get(project, key, value, principal)
      : this.db.prepare(`
          UPDATE memory SET value = ?, author = ?, version = version + 1
          WHERE project = ? AND key = ? AND version = ? RETURNING *
        `).get(value, principal, project, key, expected)
    if (!row) throw new Error('memory version conflict')
    return { ...row } as unknown as Memory
  }
}

function validateText(value: string, maxBytes: number): void {
  if (!value.trim() || Buffer.byteLength(value, 'utf8') > maxBytes) throw new Error('invalid text length')
}

function validatePageSize(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid page size')
}

function enableWal(db: DatabaseSync): void {
  const deadline = performance.now() + 5_000
  const signal = new Int32Array(new SharedArrayBuffer(4))
  for (;;) {
    try {
      db.exec('PRAGMA journal_mode = WAL')
      return
    } catch (error) {
      if (!(error instanceof Error) || !('errcode' in error) || error.errcode !== 5 ||
          performance.now() >= deadline) throw error
      // SQLite can return SQLITE_BUSY immediately when two processes switch journal mode.
      Atomics.wait(signal, 0, 0, 25)
    }
  }
}
