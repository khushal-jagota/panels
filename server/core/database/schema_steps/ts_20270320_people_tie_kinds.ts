import type { SchemaStepBody } from './contracts.ts';

export const people_tie_kinds_step: SchemaStepBody = {
  revision: 'ts_20270320_people_tie_kinds',
  apply(tx) {
    tx.run(`CREATE TABLE people_tie_kinds (
      id TEXT PRIMARY KEY NOT NULL,
      forward TEXT NOT NULL,
      reverse TEXT NOT NULL,
      carries_messages INTEGER NOT NULL
    )`);
    tx.run(`INSERT INTO people_tie_kinds
      SELECT 'custom:' || min(id), kind_json ->> 'forward', kind_json ->> 'reverse',
        kind_json ->> 'carries_messages'
      FROM people_ties WHERE json_type(kind_json)='object' GROUP BY 2,3,4`);
    tx.run(`UPDATE people_ties SET kind_json = CASE WHEN json_type(kind_json)='text'
      THEN json_extract(kind_json,'$') ELSE (
        SELECT id FROM people_tie_kinds WHERE forward = kind_json ->> 'forward'
          AND reverse = kind_json ->> 'reverse' AND carries_messages = kind_json ->> 'carries_messages'
      ) END`);
    tx.run('ALTER TABLE people_ties RENAME COLUMN kind_json TO kind_id');
    tx.run('CREATE INDEX people_ties_kind ON people_ties(kind_id)');
  },
};
