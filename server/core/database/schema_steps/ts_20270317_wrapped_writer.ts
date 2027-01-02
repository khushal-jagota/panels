import type { SchemaStepBody } from './contracts.ts';

export const wrapped_writer_step: SchemaStepBody = {
  revision: 'ts_20270317_wrapped_writer',
  apply(tx) {
    tx.run(`CREATE TABLE wrapped_writer (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1),
      backend_key TEXT NOT NULL, account_id TEXT NOT NULL, model_id TEXT NOT NULL
    )`);
  },
};
