import type { SchemaStepBody } from './contracts.ts';

export const memory_imports_step: SchemaStepBody = {
  revision: 'ts_20270301_memory_imports',
  apply(tx) {
    tx.run(`CREATE TABLE memory_imports (
      id TEXT PRIMARY KEY, summary TEXT NOT NULL CHECK(json_valid(summary)),
      plan TEXT NOT NULL CHECK(json_valid(plan)))`);
  },
};
