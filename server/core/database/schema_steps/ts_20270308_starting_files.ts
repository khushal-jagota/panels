/** The files that a new agent home starts with, one set for each kind of agent. */
import type { SchemaStepBody } from './contracts.ts';

export const starting_files_step: SchemaStepBody = {
  revision: 'ts_20270308_starting_files',
  apply(tx) {
    tx.run(`CREATE TABLE starting_files (
      file_set TEXT NOT NULL, path TEXT NOT NULL, read_when TEXT NOT NULL, text TEXT NOT NULL,
      updated_at REAL NOT NULL, PRIMARY KEY(file_set,path))`);
  },
};
