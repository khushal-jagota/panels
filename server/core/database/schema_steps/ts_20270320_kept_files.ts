import type { SchemaStepBody } from './contracts.ts';

export const kept_files_step: SchemaStepBody = {
  revision: 'ts_20270320_kept_files',
  apply(tx) {
    tx.run(`CREATE TABLE kept_files (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      byte_count INTEGER NOT NULL,
      media_type TEXT NOT NULL,
      kept_at INTEGER NOT NULL,
      kept_by TEXT NOT NULL,
      words TEXT NOT NULL,
      in_bin INTEGER NOT NULL DEFAULT 0
    )`);
  },
};
