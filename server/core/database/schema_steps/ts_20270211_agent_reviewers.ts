/** An agent that reviews gets its review as a need, and the record finds it by its conversation. */
import type { SchemaStepBody } from './contracts.ts';

export const agent_reviewers_step: SchemaStepBody = {
  revision: 'ts_20270211_agent_reviewers',
  apply(tx) {
    // SQLite cannot change a CHECK, so the table is made again.
    tx.run(
      "CREATE TABLE needs_new (need_key TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('step_opener','review_notice','error_alert','memory_notice','turn_failure_notice','source_failure_notice','delivery_failure_notice','assignment_notice','completion_notice','schedule_wake','schedule_failure','first_message')),ticket_id TEXT,recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('chief','manager','ticket','reviewer')),recipient_id TEXT NOT NULL,summary TEXT,measure_source_id TEXT,source_episode INTEGER,source_responsibility_revision INTEGER,state TEXT NOT NULL CHECK(state IN ('open','in_flight','done','stopping')),submission_id TEXT,not_before INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,turn_stop_origin TEXT)",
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
    tx.run('CREATE INDEX agents_conversation ON agents(conversation_id)');
  },
};
