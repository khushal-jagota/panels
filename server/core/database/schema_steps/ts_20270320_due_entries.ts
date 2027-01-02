import type { SchemaStepBody } from './contracts.ts';

export const due_entries_step: SchemaStepBody = {
  revision: 'ts_20270320_due_entries',
  apply(tx) {
    tx.run(`CREATE TABLE due_entries (
      name TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL,
      thing_id TEXT NOT NULL,
      person_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      revision TEXT NOT NULL
    )`);
    tx.run('CREATE INDEX due_entries_at ON due_entries(at)');
  },
};
