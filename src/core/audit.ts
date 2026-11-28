import type { DatabaseSync } from 'node:sqlite'

export interface AuditEvent {
  sequence: number
  occurredAt: string
  actor: string
  project: string
  operation: string
  objectId: string
  outcome: string
}

export function migrateAudit(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE audit (
      sequence INTEGER PRIMARY KEY,
      occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      actor TEXT NOT NULL, project TEXT NOT NULL, operation TEXT NOT NULL,
      object_id TEXT NOT NULL, outcome TEXT NOT NULL
    );
    CREATE TRIGGER audit_message_insert AFTER INSERT ON messages BEGIN
      INSERT INTO audit(actor, project, operation, object_id, outcome)
      VALUES (NEW.sender, NEW.project, 'message.' || NEW.operation, NEW.id, 'stored');
    END;
    CREATE TRIGGER audit_message_ack AFTER UPDATE OF acknowledged ON messages
    WHEN NEW.acknowledged = 1 AND OLD.acknowledged = 0 BEGIN
      INSERT INTO audit(actor, project, operation, object_id, outcome)
      VALUES (NEW.recipient, NEW.project, 'message.acknowledge', NEW.id, 'acknowledged');
    END;
    CREATE TRIGGER audit_memory_insert AFTER INSERT ON memory BEGIN
      INSERT INTO audit(actor, project, operation, object_id, outcome)
      VALUES (NEW.author, NEW.project, 'memory.put', NEW.key, 'stored');
    END;
    CREATE TRIGGER audit_memory_update AFTER UPDATE ON memory BEGIN
      INSERT INTO audit(actor, project, operation, object_id, outcome)
      VALUES (NEW.author, NEW.project, 'memory.put', NEW.key, 'stored');
    END;
    CREATE TRIGGER audit_task_insert AFTER INSERT ON tasks BEGIN
      INSERT INTO audit(actor, project, operation, object_id, outcome)
      VALUES (NEW.requester, NEW.project, 'task.enqueue', NEW.id, NEW.status);
    END;
    CREATE TRIGGER audit_task_update AFTER UPDATE OF status ON tasks
    WHEN NEW.status != OLD.status BEGIN
      INSERT INTO audit(actor, project, operation, object_id, outcome)
      VALUES (CASE WHEN NEW.status = 'cancelled' THEN NEW.requester ELSE 'worker' END,
              NEW.project, 'task.transition', NEW.id, NEW.status);
    END;
    PRAGMA user_version = 2;
  `)
}

export function readAudit(db: DatabaseSync, limit: number, after: number): AuditEvent[] {
  if (!Number.isSafeInteger(after) || after < 0) throw new Error('invalid audit cursor')
  return db.prepare(`
    SELECT sequence, occurred_at AS occurredAt, actor, project, operation,
           object_id AS objectId, outcome
    FROM audit WHERE sequence > ? ORDER BY sequence LIMIT ?
  `).all(after, limit).map(row => ({ ...row }) as unknown as AuditEvent)
}
