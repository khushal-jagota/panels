/** The pages of Your month, wrapped. A page stays as it was made, also when its Tickets go. A month without its page is not finished. */
import type { SchemaStepBody } from './contracts.ts';

export const wrapped_months_step: SchemaStepBody = {
  revision: 'ts_20270226_wrapped_months',
  apply(tx) {
    tx.run(
      'CREATE TABLE wrapped_months (month TEXT PRIMARY KEY, started_at INTEGER NOT NULL, page TEXT, tokens INTEGER, model TEXT)',
    );
  },
};
