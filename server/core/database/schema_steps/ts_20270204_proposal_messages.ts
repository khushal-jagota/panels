import type { SchemaStepBody } from './contracts.ts';

/**
 * A message that the User sent from the proposal editor, and the answer of The Boss. `before_json`
 * and `after_json` hold the parts and the design of the stage around the change, for Undo. The
 * page deletes the row when the User is done with it.
 */
export const proposal_messages_step: SchemaStepBody = {
  revision: 'ts_20270204_proposal_messages',
  apply(tx) {
    tx.run(`CREATE TABLE proposal_messages (
      message_id TEXT PRIMARY KEY,
      worker_type TEXT NOT NULL, stage TEXT NOT NULL, words TEXT NOT NULL,
      sent_at INTEGER NOT NULL, answered_at INTEGER, answer TEXT,
      before_json TEXT, after_json TEXT)`);
  },
};
