import type { SchemaStepBody } from './contracts.ts';

export const manager_schedules_step: SchemaStepBody = {
  revision: 'ts_20270108_manager_schedules',
  apply(tx) {
    tx.run(`CREATE TABLE manager_schedules (
      id TEXT PRIMARY KEY, actor_kind TEXT NOT NULL CHECK(actor_kind IN ('chief','manager')),
      actor_id TEXT NOT NULL, name TEXT NOT NULL, timing TEXT NOT NULL,
      note TEXT, ticket TEXT, next_at INTEGER, last_at INTEGER, last_ticket_id TEXT,
      result TEXT, reason TEXT, UNIQUE(actor_kind,actor_id,name),
      CHECK ((note IS NULL) != (ticket IS NULL)))`);
    tx.run('CREATE INDEX schedules_due ON manager_schedules(next_at) WHERE next_at IS NOT NULL');
    // Preserve all pending deliveries and their submission identities while extending the kind check.
    tx.run(
      "CREATE TABLE needs_new (need_key TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('step_opener','review_notice','error_alert','memory_notice','turn_failure_notice','source_failure_notice','delivery_failure_notice','assignment_notice','completion_notice','schedule_wake','schedule_failure')),ticket_id TEXT,recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('chief','manager','ticket')),recipient_id TEXT NOT NULL,summary TEXT,measure_source_id TEXT,source_episode INTEGER,source_responsibility_revision INTEGER,state TEXT NOT NULL CHECK(state IN ('open','in_flight','done','stopping')),submission_id TEXT,not_before INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,turn_stop_origin TEXT)",
    );
    tx.run('INSERT INTO needs_new SELECT * FROM needs ORDER BY rowid');
    tx.run('DROP TABLE needs');
    tx.run('ALTER TABLE needs_new RENAME TO needs');
    tx.run(
      "CREATE INDEX needs_open_recipient ON needs(recipient_kind,recipient_id,created_at) WHERE state='open'",
    );
    tx.run('CREATE INDEX needs_submission ON needs(submission_id) WHERE submission_id IS NOT NULL');
    tx.run('CREATE INDEX needs_ticket ON needs(ticket_id) WHERE ticket_id IS NOT NULL');
  },
};
