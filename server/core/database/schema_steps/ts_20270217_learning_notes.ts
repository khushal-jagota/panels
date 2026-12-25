/** The User's exact words in each note of the memory, next to the list of its work. */
import type { SchemaStepBody } from './contracts.ts';

export const learning_notes_step: SchemaStepBody = {
  revision: 'ts_20270217_learning_notes',
  apply(tx) {
    tx.run(
      'CREATE TABLE learning_notes (note TEXT PRIMARY KEY, own_words TEXT NOT NULL CHECK(json_valid(own_words)))',
    );
    // A note that nobody filed yet has no words here, so the memory reads its work again.
    tx.run(
      `UPDATE learning_work SET state='read',attempts=0,next_try_at=0
       WHERE kind IN ('ticket','day','version') AND state IN ('file','set_aside') AND note IS NOT NULL`,
    );
  },
};
