import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

type Status = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'

export interface Task {
  id: string
  requester: string
  project: string
  target: string
  prompt: string
  status: Status
  result: string | null
  cancelRequested: boolean
}

const fields = 'id, requester, project, target, prompt, status, result, cancel_requested AS cancelRequested'

function taskFrom(row: Record<string, unknown> | undefined): Task | undefined {
  return row ? { ...row, cancelRequested: row.cancelRequested === 1 } as unknown as Task : undefined
}

export class Tasks {
  private readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
    db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
        requester TEXT NOT NULL, project TEXT NOT NULL, target TEXT NOT NULL,
        prompt TEXT NOT NULL, request_key TEXT NOT NULL, status TEXT NOT NULL
          CHECK(status IN ('queued','running','succeeded','failed','cancelled','interrupted')),
        result TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0, UNIQUE(requester, request_key)
      );
      CREATE TABLE IF NOT EXISTS task_handles (
        task_id TEXT PRIMARY KEY REFERENCES tasks(id),
        handle TEXT NOT NULL,
        target_signature TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS task_claim ON tasks(status, target, sequence);
    `)
    if (!db.prepare('PRAGMA table_info(tasks)').all().some(column => column.name === 'cancel_requested')) {
      db.exec('ALTER TABLE tasks ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0')
    }
  }

  retryTarget(requester: string, project: string, key: string): string | undefined {
    const row = this.db.prepare('SELECT target FROM tasks WHERE requester = ? AND project = ? AND request_key = ?')
      .get(requester, project, key)
    return typeof row?.target === 'string' ? row.target : undefined
  }

  enqueue(requester: string, project: string, target: string, prompt: string, key: string): Task {
    if (!prompt.trim() || Buffer.byteLength(prompt) > 65_536 || !key.trim() || Buffer.byteLength(key) > 256) {
      throw new Error('invalid task input')
    }
    const inserted = taskFrom(this.db.prepare(`
      INSERT INTO tasks(id, requester, project, target, prompt, request_key, status)
      VALUES (?, ?, ?, ?, ?, ?, 'queued') ON CONFLICT(requester, request_key) DO NOTHING RETURNING ${fields}
    `).get(randomUUID(), requester, project, target, prompt, key))
    if (inserted) return inserted
    const original = taskFrom(this.db.prepare(`
      SELECT ${fields} FROM tasks WHERE requester = ? AND request_key = ?
    `).get(requester, key))
    if (!original || original.project !== project || original.target !== target || original.prompt !== prompt) {
      throw new Error('idempotency conflict')
    }
    return original
  }

  get(requester: string, id: string): Task {
    const task = taskFrom(this.db.prepare(`SELECT ${fields} FROM tasks WHERE id = ? AND requester = ?`).get(id, requester))
    if (!task) throw new Error('forbidden')
    return task
  }

  claim(targets: readonly string[]): Task | undefined {
    if (!targets.length) return
    const placeholders = targets.map(() => '?').join(', ')
    return taskFrom(this.db.prepare(`
      UPDATE tasks SET status = 'running'
      WHERE sequence = (
        SELECT sequence FROM tasks WHERE status = 'queued' AND target IN (${placeholders})
        ORDER BY sequence LIMIT 1
      ) RETURNING ${fields}
    `).get(...targets))
  }

  finish(id: string, status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted', result: string): void {
    if (Buffer.byteLength(result) > 262_144) throw new Error('task result too large')
    const change = this.db.prepare(`
      UPDATE tasks SET status = ?, result = ? WHERE id = ? AND status = 'running'
        AND (? != 'cancelled' OR cancel_requested = 1)
    `).run(status, result, id, status)
    if (!change.changes) throw new Error('invalid task transition')
  }

  cancel(requester: string, id: string): Task {
    const existing = this.get(requester, id)
    if (existing.status === 'cancelled') return existing
    const task = taskFrom(this.db.prepare(`
      UPDATE tasks SET
        status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
        cancel_requested = 1
      WHERE id = ? AND status IN ('queued', 'running') RETURNING ${fields}
    `).get(id))
    if (!task) throw new Error('task cannot be cancelled in its current state')
    return task
  }

  cancellationRequested(id: string): boolean {
    return this.db.prepare('SELECT cancel_requested FROM tasks WHERE id = ?').get(id)?.cancel_requested === 1
  }

  saveHandle(id: string, handle: string, signature: string): void {
    this.db.prepare('INSERT INTO task_handles(task_id, handle, target_signature) VALUES (?, ?, ?)').run(id, handle, signature)
  }

  recoverable(): Array<{ task: Task, handle: string, signature: string }> {
    return this.db.prepare(`
      SELECT ${fields}, handle, target_signature FROM tasks JOIN task_handles ON task_id = id
      WHERE status = 'running' ORDER BY sequence
    `).all().map(({ handle, target_signature, ...task }) => ({
      task: taskFrom(task)!, handle: String(handle), signature: String(target_signature),
    }))
  }

  // Call at scheduler startup only, after acquiring exclusive ownership.
  recover(): void {
    this.db.prepare("UPDATE tasks SET status = 'interrupted' WHERE status = 'running'").run()
  }
}
