import type { SchemaStepBody } from './contracts.ts';

/** The model picker asks which programs a machine used. The machine stands behind long text in a
 * conversation, so without this index that question reads the text of every conversation. */
export const conversation_machine_index_step: SchemaStepBody = {
  revision: 'ts_20270228_conversation_machine_index',
  apply(tx) {
    tx.run(
      'CREATE INDEX idx_conversations_machine_program ON conversations(machine_id,backend_key)',
    );
  },
};
