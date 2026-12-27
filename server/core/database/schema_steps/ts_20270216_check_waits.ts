/** Agents can wait for the checks of a pull request, and get the result as a notice. */
import type { SchemaStepBody } from './contracts.ts';

export const check_waits_step: SchemaStepBody = {
  revision: 'ts_20270216_check_waits',
  apply(tx) {
    // `required_checks` is empty until GitHub gave the rules of the target branch. `seen` holds a
    // result that one more look must confirm.
    tx.run(
      `CREATE TABLE check_waits (id TEXT PRIMARY KEY,
      actor_kind TEXT NOT NULL CHECK(actor_kind IN ('chief','manager','ticket')),actor_id TEXT NOT NULL,
      account_id TEXT NOT NULL,repository TEXT NOT NULL,number INTEGER NOT NULL,
      required_checks TEXT,seen TEXT,started_at INTEGER NOT NULL,
      UNIQUE(actor_kind,actor_id,repository,number))`,
    );
    // SQLite cannot change a CHECK, so the table is made again.
    tx.run(
      "CREATE TABLE needs_new (need_key TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('step_opener','review_notice','error_alert','memory_notice','turn_failure_notice','source_failure_notice','delivery_failure_notice','assignment_notice','completion_notice','schedule_wake','schedule_failure','first_message','check_result')),ticket_id TEXT,recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('chief','manager','ticket','reviewer')),recipient_id TEXT NOT NULL,summary TEXT,measure_source_id TEXT,source_episode INTEGER,source_responsibility_revision INTEGER,state TEXT NOT NULL CHECK(state IN ('open','in_flight','done','stopping')),submission_id TEXT,not_before INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,turn_stop_origin TEXT)",
    );
    const columns =
      'need_key,kind,ticket_id,recipient_kind,recipient_id,summary,measure_source_id,source_episode,source_responsibility_revision,state,submission_id,not_before,created_at,updated_at,turn_stop_origin';
    tx.run(`INSERT INTO needs_new(${columns}) SELECT ${columns} FROM needs ORDER BY rowid`);
    tx.run('DROP TABLE needs');
    tx.run('ALTER TABLE needs_new RENAME TO needs');
    tx.run(
      "CREATE INDEX needs_open_recipient ON needs(recipient_kind,recipient_id,created_at) WHERE state='open'",
    );
    tx.run('CREATE INDEX needs_submission ON needs(submission_id) WHERE submission_id IS NOT NULL');
    tx.run('CREATE INDEX needs_ticket ON needs(ticket_id) WHERE ticket_id IS NOT NULL');
  },
};
