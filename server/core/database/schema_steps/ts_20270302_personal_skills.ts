import type { SchemaStepBody } from './contracts.ts';

export const personal_skills_step: SchemaStepBody = {
  revision: 'ts_20270302_personal_skills',
  apply(tx) {
    tx.run(`CREATE TABLE personal_skills (
      name TEXT PRIMARY KEY COLLATE NOCASE,
      source_text TEXT NOT NULL,
      files TEXT NOT NULL CHECK(json_valid(files)),
      computer TEXT NOT NULL,
      source_machine TEXT NOT NULL,
      shared_folder TEXT)`);
  },
};
