import type { SchemaStepBody } from './contracts.ts';

export const manager_black_and_white_step: SchemaStepBody = {
  revision: 'ts_20270209_manager_black_and_white',
  apply(tx) {
    tx.run(
      'ALTER TABLE managers ADD COLUMN black_and_white INTEGER NOT NULL DEFAULT 0 CHECK (black_and_white IN (0,1))',
    );
  },
};
