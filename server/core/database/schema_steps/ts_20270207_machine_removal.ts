/** A removed machine keeps its row for the history of its work. */
import type { SchemaStepBody } from './contracts.ts';

export const machine_removal_step: SchemaStepBody = {
  revision: 'ts_20270207_machine_removal',
  apply(tx) {
    tx.run('ALTER TABLE machines ADD COLUMN removed_at_ms INTEGER');
    tx.run('ALTER TABLE machines ADD COLUMN kept_work_json TEXT');
  },
};
