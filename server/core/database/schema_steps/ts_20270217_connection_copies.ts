/** Which accounts have a copy of their login on a machine. */
import type { SchemaStepBody } from './contracts.ts';

export const connection_copies_step: SchemaStepBody = {
  revision: 'ts_20270217_connection_copies',
  apply(tx) {
    // The names stay here, because a person can disconnect an account after a machine is lost.
    tx.run(
      'CREATE TABLE connection_copies (machine_id TEXT NOT NULL, account_id TEXT NOT NULL, service_name TEXT NOT NULL, account_name TEXT, sent_at INTEGER NOT NULL, PRIMARY KEY (machine_id, account_id))',
    );
  },
};
