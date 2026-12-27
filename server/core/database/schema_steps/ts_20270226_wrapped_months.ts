/** The finished pages of Your month, wrapped. A page stays as it was made, also when its Tickets go. */
import type { SchemaStepBody } from './contracts.ts';

export const wrapped_months_step: SchemaStepBody = {
  revision: 'ts_20270226_wrapped_months',
  apply(tx) {
    tx.run(
      'CREATE TABLE wrapped_months (month TEXT PRIMARY KEY, page TEXT NOT NULL, tokens INTEGER NOT NULL, model TEXT NOT NULL, made_at INTEGER NOT NULL)',
    );
  },
};
