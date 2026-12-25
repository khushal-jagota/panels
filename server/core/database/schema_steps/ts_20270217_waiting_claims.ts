/** The claims of the memory that wait in Review. GBrain keeps their words. */
import type { SchemaStepBody } from './contracts.ts';

export const waiting_claims_step: SchemaStepBody = {
  revision: 'ts_20270217_waiting_claims',
  apply(tx) {
    // GBrain gives each new claim a higher number, so a skip covers all claims up to one number.
    tx.run(`CREATE TABLE waiting_claims (
      only_row INTEGER PRIMARY KEY CHECK(only_row=1),
      claims INTEGER NOT NULL CHECK(claims>=0), newest INTEGER NOT NULL,
      waiting_since INTEGER NOT NULL,
      skipped_through INTEGER NOT NULL DEFAULT 0)`);
  },
};
