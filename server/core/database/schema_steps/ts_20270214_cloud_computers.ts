/** The box behind a machine that Panels makes for one Ticket, and a machine that sleeps on purpose. */
import type { SchemaStepBody } from './contracts.ts';

export const cloud_computers_step: SchemaStepBody = {
  revision: 'ts_20270214_cloud_computers',
  apply(tx) {
    tx.run(
      'CREATE TABLE cloud_computers (machine_id TEXT PRIMARY KEY REFERENCES machines(machine_id), account_id TEXT, failed_tries INTEGER NOT NULL DEFAULT 0 CHECK (failed_tries>=0), problem TEXT, problem_since_ms INTEGER, CHECK ((problem IS NULL)=(problem_since_ms IS NULL)))',
    );
    tx.run('ALTER TABLE machine_presence ADD COLUMN asleep_since_ms INTEGER');
  },
};
