/** The live HTML pages in the messages of agents, and the one answer of each page. */
import type { SchemaStepBody } from './contracts.ts';

export const message_pages_step: SchemaStepBody = {
  revision: 'ts_20270220_message_pages',
  apply(tx) {
    // A message from before this step has no rows, so its links to HTML files stay links.
    tx.run(`CREATE TABLE conversation_message_pages (
      conversation_id TEXT NOT NULL, sequence INTEGER NOT NULL,
      place INTEGER NOT NULL CHECK(place>=0),
      answers TEXT CHECK(answers IS NULL OR json_valid(answers)),
      message_id TEXT CHECK((message_id IS NULL)=(answers IS NULL)),
      PRIMARY KEY(conversation_id,sequence,place),
      FOREIGN KEY(conversation_id,sequence) REFERENCES conversation_events(conversation_id,sequence) ON DELETE CASCADE
    ) WITHOUT ROWID`);
  },
};
