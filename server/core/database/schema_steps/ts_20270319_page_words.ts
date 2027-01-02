import type { SchemaStepBody } from './contracts.ts';

/**
 * The text of a page is the list of its saved steps. A row never changes. `page_word_copies` only
 * makes a read faster.
 */
export const page_words_step: SchemaStepBody = {
  revision: 'ts_20270319_page_words',
  apply(tx) {
    tx.run(`CREATE TABLE page_word_saves (
      id TEXT NOT NULL PRIMARY KEY,
      page_id TEXT NOT NULL,
      last_step INTEGER NOT NULL,
      client TEXT NOT NULL,
      steps TEXT NOT NULL,
      act_id TEXT NOT NULL,
      change_number INTEGER NOT NULL,
      made_by TEXT NOT NULL,
      saved_at INTEGER NOT NULL,
      UNIQUE (page_id, last_step)
    )`);
    tx.run(`CREATE TABLE page_word_copies (
      page_id TEXT NOT NULL,
      last_step INTEGER NOT NULL,
      document TEXT NOT NULL,
      PRIMARY KEY (page_id, last_step)
    )`);
  },
};
