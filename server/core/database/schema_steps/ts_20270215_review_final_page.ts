/** The final page of Review that The Boss made. One home has one. */
import type { SchemaStepBody } from './contracts.ts';

export const review_final_page_step: SchemaStepBody = {
  revision: 'ts_20270215_review_final_page',
  apply(tx) {
    tx.run(`CREATE TABLE review_final_page (
      only_row INTEGER PRIMARY KEY CHECK(only_row=1), page TEXT NOT NULL)`);
  },
};
