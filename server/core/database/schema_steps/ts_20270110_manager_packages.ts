import type { SchemaStepBody } from './contracts.ts';

/**
 * What ties a Manager to packages: the one that it came from, its own draft, and the key that lets
 * this home publish that package again. The key is here so that every backup and move carries it.
 */
export const manager_packages_step: SchemaStepBody = {
  revision: 'ts_20270110_manager_packages',
  apply(tx) {
    tx.run(`CREATE TABLE manager_packages (
      manager_id TEXT PRIMARY KEY REFERENCES managers(id) ON DELETE CASCADE,
      added_package_id TEXT,
      draft TEXT, draft_revision INTEGER NOT NULL DEFAULT 0,
      package_id TEXT UNIQUE, publish_key TEXT,
      published_revision INTEGER, published_at INTEGER,
      CHECK ((package_id IS NULL) = (publish_key IS NULL)))`);
    // A new Manager from a package speaks first, so its first message waits as a need. The table
    // is made again only because SQLite cannot change the list of kinds. Every row stays.
    tx.run(
      "CREATE TABLE needs_new (need_key TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('step_opener','review_notice','error_alert','memory_notice','turn_failure_notice','source_failure_notice','delivery_failure_notice','assignment_notice','completion_notice','schedule_wake','schedule_failure','first_message')),ticket_id TEXT,recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('chief','manager','ticket')),recipient_id TEXT NOT NULL,summary TEXT,measure_source_id TEXT,source_episode INTEGER,source_responsibility_revision INTEGER,state TEXT NOT NULL CHECK(state IN ('open','in_flight','done','stopping')),submission_id TEXT,not_before INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,turn_stop_origin TEXT)",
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
