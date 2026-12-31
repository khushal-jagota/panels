/** Each place outside the app where the User talks with The Boss, and the cards that it shows. */
import type { SchemaStepBody } from './contracts.ts';

export const boss_chat_places_step: SchemaStepBody = {
  revision: 'ts_20270306_boss_chat_places',
  apply(tx) {
    tx.run(`CREATE TABLE boss_chat_places (
      place_id TEXT PRIMARY KEY, linked_at REAL NOT NULL,
      conversation_id TEXT, sequence INTEGER NOT NULL, posted_sequence INTEGER NOT NULL,
      restored_at REAL, restore_told INTEGER NOT NULL CHECK(restore_told IN (0,1)),
      saved_text TEXT NOT NULL, next_choice TEXT)`);
    tx.run(`CREATE TABLE boss_chat_cards (
      card_id TEXT PRIMARY KEY,
      place_id TEXT NOT NULL REFERENCES boss_chat_places(place_id) ON DELETE CASCADE,
      identity TEXT NOT NULL, source TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('announced','wanted','posted','answered','settled')),
      handle TEXT, result TEXT, UNIQUE(place_id,identity))`);
  },
};
