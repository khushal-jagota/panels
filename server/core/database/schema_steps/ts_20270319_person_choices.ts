import type { SchemaStepBody } from './contracts.ts';

export const person_choices_step: SchemaStepBody = {
  revision: 'ts_20270319_person_choices',
  apply(tx) {
    tx.run(`CREATE TABLE person_choices (
      person_id TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY(person_id, name)
    )`);
  },
};
