/** The messages that the User finished in Review while an older one in the conversation still waits. */
import type { SchemaStepBody } from './contracts.ts';

export const finished_messages_step: SchemaStepBody = {
  revision: 'ts_20270224_finished_messages',
  apply(tx) {
    tx.run(
      "ALTER TABLE conversations ADD COLUMN owner_finished_sequences TEXT NOT NULL DEFAULT '[]'",
    );
  },
};
