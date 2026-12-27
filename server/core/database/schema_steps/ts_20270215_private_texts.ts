/** The secrets that the home itself needs, sealed with the key of Connections. */
import type { SchemaStepBody } from './contracts.ts';

export const private_texts_step: SchemaStepBody = {
  revision: 'ts_20270215_private_texts',
  apply(tx) {
    tx.run(
      'CREATE TABLE connection_private_texts (name TEXT PRIMARY KEY, sealed TEXT NOT NULL, updated_at INTEGER NOT NULL)',
    );
  },
};
