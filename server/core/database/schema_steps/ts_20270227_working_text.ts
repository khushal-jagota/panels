/** How the User wants The Boss and the Managers to work with them. One row holds the text, its versions and its lock. */
import type { SchemaStepBody } from './contracts.ts';

export const working_text_step: SchemaStepBody = {
  revision: 'ts_20270227_working_text',
  apply(tx) {
    tx.run(
      'CREATE TABLE working_text (id INTEGER PRIMARY KEY CHECK(id=1), saved TEXT NOT NULL CHECK(json_valid(saved)))',
    );
  },
};
