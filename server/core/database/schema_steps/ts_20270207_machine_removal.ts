/** A removed machine keeps its row for the history of its work. */
import type { SchemaStepBody } from './contracts.ts';

export const machine_removal_step: SchemaStepBody = {
  revision: 'ts_20270207_machine_removal',
  apply(tx) {
    tx.run('ALTER TABLE machines ADD COLUMN removed_at_ms INTEGER');
    tx.run('ALTER TABLE machines ADD COLUMN kept_work_json TEXT');
    // Messages of a person that a lost machine never got. Each row goes when its message is sent.
    tx.run(
      'CREATE TABLE moved_messages (position INTEGER PRIMARY KEY AUTOINCREMENT,owner_key TEXT NOT NULL,message_id TEXT NOT NULL UNIQUE,sender_label TEXT NOT NULL,text TEXT NOT NULL,sent_to TEXT)',
    );
  },
};
