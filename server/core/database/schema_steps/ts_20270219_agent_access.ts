import type { SchemaStepBody } from './contracts.ts';

/** One value for each agent program, below the switch for all. No row means that nobody chose. */
export const agent_access_step: SchemaStepBody = {
  revision: 'ts_20270219_agent_access',
  apply(tx) {
    tx.run(
      "CREATE TABLE agent_access (program TEXT PRIMARY KEY, access TEXT NOT NULL CHECK (access IN ('full','ask_first')), changed_at INTEGER NOT NULL)",
    );
    // The agent that wrote a content into the folder of another agent, as JSON.
    tx.run(
      'CREATE TABLE file_writers (folder TEXT NOT NULL, content_id TEXT NOT NULL, byte_count INTEGER NOT NULL, writer TEXT NOT NULL, PRIMARY KEY(folder,content_id,writer)) WITHOUT ROWID',
    );
    // Each open of a file asks which programs worked here.
    tx.run('CREATE INDEX idx_conversations_backend_key ON conversations(backend_key)');
  },
};
