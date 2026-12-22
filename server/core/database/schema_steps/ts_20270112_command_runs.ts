/**
 * The home's record of each command run: the machine that it went to, and whether its result
 * reached the receiver. The receiver takes each attempt's result once. An attempt also records that
 * the Ticket's Worker asked for the rerun, so the Worker hears if it fails.
 */
import type { SchemaStepBody } from './contracts.ts';

export const command_runs_step: SchemaStepBody = {
  revision: 'ts_20270112_command_runs',
  apply(tx) {
    tx.run(
      'ALTER TABLE ticket_step_attempts ADD COLUMN rerun_by_worker INTEGER NOT NULL DEFAULT 0',
    );
    tx.run(
      'CREATE TABLE command_runs (attempt_id TEXT PRIMARY KEY,ticket_id TEXT NOT NULL,machine_id TEXT NOT NULL,command_id TEXT NOT NULL,sent_at_ms INTEGER NOT NULL,ended_at_ms INTEGER,result_json TEXT)',
    );
    tx.run('CREATE INDEX command_runs_ticket ON command_runs(ticket_id)');
    // The mover reads the unfinished runs on every pass, and finished ones only add up.
    tx.run(
      'CREATE INDEX command_runs_unfinished ON command_runs(attempt_id) WHERE ended_at_ms IS NULL',
    );
  },
};
