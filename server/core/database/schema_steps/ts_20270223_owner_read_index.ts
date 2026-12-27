import type { SchemaStepBody } from './contracts.ts';

/** A start asks each conversation what the User read. The rows are wide, so it reads this instead. */
export const owner_read_index_step: SchemaStepBody = {
  revision: 'ts_20270223_owner_read_index',
  apply(tx) {
    tx.run(
      'CREATE INDEX conversation_owner_read ON conversations(conversation_id,owner_read_through_sequence)',
    );
  },
};
