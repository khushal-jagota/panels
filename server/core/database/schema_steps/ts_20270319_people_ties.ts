import type { SchemaStepBody } from './contracts.ts';

export const people_ties_step: SchemaStepBody = {
  revision: 'ts_20270319_people_ties',
  apply(tx) {
    tx.run(`CREATE TABLE people_ties (
      id TEXT PRIMARY KEY NOT NULL,
      from_page TEXT NOT NULL,
      to_page TEXT NOT NULL,
      kind_json TEXT NOT NULL,
      start_day TEXT,
      end_day TEXT,
      note TEXT
    )`);
    tx.run('CREATE INDEX people_ties_from ON people_ties(from_page)');
    tx.run('CREATE INDEX people_ties_to ON people_ties(to_page)');
  },
};
