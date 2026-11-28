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
}

const fields = 'id, requester, project, target, prompt, status, result'

function taskFrom(row: Record<string, unknown> | undefined): Task | undefined {
  return row ? { ...row } as unknown as Task : undefined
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
        result TEXT, UNIQUE(requester, request_key)
      );
      CREATE INDEX IF NOT EXISTS task_claim ON tasks(status, target, sequence);
    `)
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

  finish(id: string, status: 'succeeded' | 'failed', result: string): void {
    if (Buffer.byteLength(result) > 262_144) throw new Error('task result too large')
    const change = this.db.prepare(`
      UPDATE tasks SET status = ?, result = ? WHERE id = ? AND status = 'running'
    `).run(status, result, id)
    if (!change.changes) throw new Error('invalid task transition')
  }

  cancel(requester: string, id: string): Task {
    const existing = this.get(requester, id)
    if (existing.status === 'cancelled') return existing
    const task = taskFrom(this.db.prepare(`
      UPDATE tasks SET status = 'cancelled' WHERE id = ? AND status = 'queued' RETURNING ${fields}
    `).get(id))
    if (!task) throw new Error('task cannot be cancelled in its current state')
    return task
  }

  // Call at scheduler startup only, after acquiring exclusive ownership.
  recover(): void {
    this.db.prepare("UPDATE tasks SET status = 'interrupted' WHERE status = 'running'").run()
  }
}
