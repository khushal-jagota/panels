/** What the memory learns from finished work, and the guidance that each stage had over time. */
import type { SchemaStepBody } from './contracts.ts';
import { check_waits_step } from './ts_20270216_check_waits.ts';

export const learning_step: SchemaStepBody = {
  revision: 'ts_20270216_learning',
  apply(tx, data) {
    // A home that ran the memory before its release has the step before this one, but not this older
    // one, which came from another branch.
    if (!data!.all("SELECT 1 FROM sqlite_schema WHERE name='check_waits'").length)
      check_waits_step.apply(tx, data);
    // A stage that nobody changed has no row, and its version is 1.
    tx.run(`CREATE TABLE stage_versions (
      worker_type TEXT NOT NULL REFERENCES worker_types(worker_type) ON DELETE CASCADE,
      stage_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
      saved_at INTEGER NOT NULL, saved_by_kind TEXT, saved_by_id TEXT,
      reason TEXT, problem TEXT, text_json TEXT NOT NULL CHECK(json_valid(text_json)),
      PRIMARY KEY(worker_type,stage_id,version))`);
    tx.run(`CREATE TABLE stage_learning (
      worker_type TEXT NOT NULL REFERENCES worker_types(worker_type) ON DELETE CASCADE,
      stage_id TEXT NOT NULL, guidance_locked INTEGER NOT NULL DEFAULT 0 CHECK(guidance_locked IN (0,1)),
      locked_questions TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(locked_questions)),
      waiting TEXT CHECK(waiting IS NULL OR json_valid(waiting)),
      PRIMARY KEY(worker_type,stage_id))`);
    tx.run(`CREATE TABLE worker_type_learning (
      worker_type TEXT PRIMARY KEY REFERENCES worker_types(worker_type) ON DELETE CASCADE,
      advice TEXT NOT NULL DEFAULT '')`);
    tx.run(`CREATE TABLE learning_work (
      kind TEXT NOT NULL, subject_id TEXT NOT NULL, moment TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('read','file','done','set_aside')),
      attempts INTEGER NOT NULL DEFAULT 0, next_try_at INTEGER NOT NULL DEFAULT 0, note TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(kind,subject_id,moment))`);
    tx.run(
      "CREATE INDEX learning_work_open ON learning_work(next_try_at) WHERE state IN ('read','file')",
    );
    tx.run('CREATE TABLE learning_tokens (used_at INTEGER NOT NULL, tokens INTEGER NOT NULL)');
    tx.run('CREATE INDEX learning_tokens_time ON learning_tokens(used_at)');
    tx.run(
      'ALTER TABLE tickets ADD COLUMN without_memory INTEGER NOT NULL DEFAULT 0 CHECK(without_memory IN (0,1))',
    );
    tx.run(
      'ALTER TABLE tickets ADD COLUMN slowed_down TEXT CHECK(slowed_down IS NULL OR json_valid(slowed_down))',
    );
  },
};
