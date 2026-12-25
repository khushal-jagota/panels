/** Each note keeps what a message of the User answers, and the lessons of it that nobody uses. */
import type { SchemaStepBody } from './contracts.ts';

export const lessons_not_used_step: SchemaStepBody = {
  revision: 'ts_20270220_lessons_not_used',
  apply(tx) {
    tx.run(
      "ALTER TABLE learning_notes ADD COLUMN not_used TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(not_used))",
    );
    // Nobody saved what an old message answers.
    tx.run(
      `UPDATE learning_notes SET own_words=(
         SELECT json_group_array(json_object('text',value,'answers','','answered',NULL)) FROM
           (SELECT value FROM json_each(learning_notes.own_words) ORDER BY key))`,
    );
  },
};
