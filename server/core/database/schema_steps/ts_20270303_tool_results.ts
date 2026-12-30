import type { SchemaStepBody, SchemaTransaction } from './contracts.ts';

export const tool_results_step: SchemaStepBody = {
  revision: 'ts_20270303_tool_results',
  apply(tx) {
    tx.run(`CREATE TABLE conversation_tool_results (
      conversation_id TEXT NOT NULL, sequence INTEGER NOT NULL, compressed BLOB NOT NULL,
      PRIMARY KEY(conversation_id,sequence),
      FOREIGN KEY(conversation_id,sequence) REFERENCES conversation_events(conversation_id,sequence) ON DELETE CASCADE
    )`);
    // Keep progress with the rows, including when a snapshot is restored.
    tx.run(`CREATE TABLE tool_result_progress (
      id INTEGER PRIMARY KEY CHECK(id=1), conversation_id TEXT NOT NULL, sequence INTEGER NOT NULL
    )`);
  },
};

export function reverse_tool_results_step(tx: SchemaTransaction) {
  tx.run('DROP TABLE conversation_tool_results');
  tx.run('DROP TABLE tool_result_progress');
}
