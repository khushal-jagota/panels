import type { SchemaStepBody } from './contracts.ts';

export const custom_tools_step: SchemaStepBody = {
  revision: 'ts_20270319_custom_tools',
  apply(tx) {
    tx.run('ALTER TABLE connection_accounts ADD COLUMN custom_tools TEXT');
  },
};
