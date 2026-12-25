/** Each place outside the app where the User talks with The Boss. One row is one link. */
import type { SchemaStepBody } from './contracts.ts';

export const boss_chat_places_step: SchemaStepBody = {
  revision: 'ts_20270216_boss_chat_places',
  apply(tx) {
    tx.run(`CREATE TABLE boss_chat_places (
      place_id TEXT PRIMARY KEY,
      conversation_id TEXT, sequence INTEGER NOT NULL, posted_sequence INTEGER NOT NULL,
      restored_at REAL, restore_told INTEGER NOT NULL CHECK(restore_told IN (0,1)),
      saved_text TEXT NOT NULL)`);
  },
};
