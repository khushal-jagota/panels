/** The box behind a machine that Panels makes for one Ticket or Manager, and a machine that sleeps on purpose. */
import type { SchemaStepBody } from './contracts.ts';

export const cloud_computers_step: SchemaStepBody = {
  revision: 'ts_20270215_cloud_computers',
  apply(tx) {
    tx.run(
      'CREATE TABLE cloud_computers (machine_id TEXT PRIMARY KEY REFERENCES machines(machine_id), account_id TEXT, starting_since_ms INTEGER NOT NULL, waking_since_ms INTEGER, failed_tries INTEGER NOT NULL DEFAULT 0 CHECK (failed_tries>=0), problem_kind TEXT, problem_detail TEXT, problem_since_ms INTEGER, kept_work_json TEXT, CHECK ((problem_kind IS NULL)=(problem_since_ms IS NULL)))',
    );
    tx.run(
      'CREATE TABLE cloud_switch (id INTEGER PRIMARY KEY CHECK (id=1), enabled INTEGER NOT NULL CHECK (enabled IN (0,1)))',
    );
    tx.run('ALTER TABLE machine_presence ADD COLUMN asleep_since_ms INTEGER');
  },
};
