import type { SchemaStepBody } from './contracts.ts';

export const account_readings_step: SchemaStepBody = {
  revision: 'ts_20270214_account_readings',
  apply(tx) {
    // The existing login is the first account of its program.
    tx.run('ALTER TABLE machine_backend_snapshots RENAME TO previous_cards');
    tx.run(`CREATE TABLE machine_backend_snapshots (
      machine_id TEXT NOT NULL, backend_key TEXT NOT NULL, account_id TEXT NOT NULL,
      snapshot_json TEXT NOT NULL, read_at TEXT, refresh_failure_json TEXT,
      PRIMARY KEY(machine_id,backend_key,account_id))`);
    tx.run(`INSERT INTO machine_backend_snapshots
      SELECT machine_id,backend_key,backend_key,snapshot_json,read_at,refresh_failure_json
      FROM previous_cards`);
    tx.run('DROP TABLE previous_cards');

    tx.run('ALTER TABLE machine_backend_state RENAME TO previous_abilities_and_usage');
    tx.run(`CREATE TABLE machine_backend_state (
      machine_id TEXT NOT NULL REFERENCES machines(machine_id),
      backend_key TEXT NOT NULL, account_id TEXT NOT NULL, capabilities_json TEXT, usage_json TEXT,
      PRIMARY KEY(machine_id,backend_key,account_id))`);
    tx.run(`INSERT INTO machine_backend_state
      SELECT machine_id,backend_key,backend_key,capabilities_json,usage_json
      FROM previous_abilities_and_usage`);
    tx.run('DROP TABLE previous_abilities_and_usage');
  },
};
