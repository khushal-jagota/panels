/** Scripts that look at connected services on a timer, and the notes that they send. */
import type { SchemaStepBody } from './contracts.ts';

export const watch_scripts_step: SchemaStepBody = {
  revision: 'ts_20270216_watch_scripts',
  apply(tx) {
    // `text` is the last saved script. `tested_text` passed a test, and only that one runs.
    tx.run(
      `CREATE TABLE watch_scripts (
        id TEXT PRIMARY KEY,
        actor_kind TEXT NOT NULL CHECK(actor_kind IN ('chief','manager','ticket')),
        actor_id TEXT NOT NULL,
        name TEXT NOT NULL,
        text TEXT NOT NULL,
        tested_text TEXT,
        every_seconds INTEGER NOT NULL CHECK(every_seconds>=60),
        enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
        off_by TEXT CHECK(off_by IN ('owner','agent')),
        off_at INTEGER,
        memory TEXT NOT NULL DEFAULT '{}',
        next_at INTEGER,
        last_at INTEGER,
        last_good_at INTEGER,
        news_at INTEGER,
        news TEXT CHECK(news IN ('woke','ticket','held')),
        failures INTEGER NOT NULL DEFAULT 0,
        failed_since INTEGER,
        fault TEXT,
        told_at INTEGER,
        waits_until INTEGER,
        last_ticket_id TEXT,
        reads TEXT NOT NULL DEFAULT '{}',
        test TEXT,
        created_at INTEGER NOT NULL,
        UNIQUE(actor_kind,actor_id,name),
        CHECK(enabled=0 OR tested_text IS NOT NULL))`,
    );
    tx.run('CREATE INDEX watch_scripts_due ON watch_scripts(next_at) WHERE enabled=1');
    // SQLite cannot change a CHECK, so the table is made again.
    tx.run(
      "CREATE TABLE needs_new (need_key TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('step_opener','review_notice','error_alert','memory_notice','turn_failure_notice','source_failure_notice','delivery_failure_notice','assignment_notice','completion_notice','schedule_wake','schedule_failure','first_message','check_result','watch_notice')),ticket_id TEXT,recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('chief','manager','ticket','reviewer')),recipient_id TEXT NOT NULL,summary TEXT,measure_source_id TEXT,source_episode INTEGER,source_responsibility_revision INTEGER,state TEXT NOT NULL CHECK(state IN ('open','in_flight','done','stopping')),submission_id TEXT,not_before INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,turn_stop_origin TEXT)",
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
