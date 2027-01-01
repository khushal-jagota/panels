import type { SchemaStepBody } from './contracts.ts';

/** 1: the User turned the old copy of this service on again for the staff. */
export const old_copies_step: SchemaStepBody = {
  revision: 'ts_20270305_old_copies',
  apply(tx) {
    tx.run('ALTER TABLE connection_accounts ADD COLUMN old_copies_on INTEGER NOT NULL DEFAULT 0');
  },
};
