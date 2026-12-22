import type { SchemaStepBody } from './contracts.ts';

/** The conversation publishes its open questions and its last failure, and every reader uses that.
 * The mark for a failure that the User saw had no writer. The alerts no longer replay a
 * conversation, so they keep no checkpoint. Each table takes its triggers with it. */
export const one_attention_step: SchemaStepBody = {
  revision: 'ts_20270106_one_attention',
  apply(tx) {
    // The start can read a published value before it publishes again, so the old ones get the list.
    tx.run(`UPDATE signal_publication_values
      SET value=json_set(value,'$.attention.open_questions',json('[]')) WHERE value IS NOT NULL`);
    tx.run('DROP TABLE conversation_error_acknowledgements');
    tx.run('DROP TABLE conversation_attention_checkpoints');
  },
};
