import type { SchemaStepBody } from './contracts.ts';

export const hired_setup_step: SchemaStepBody = {
  revision: 'ts_20270319_hired_setup',
  apply(tx) {
    tx.run('ALTER TABLE manager_packages ADD COLUMN setup TEXT');
    tx.run('ALTER TABLE watch_scripts ADD COLUMN hired TEXT');
  },
};
