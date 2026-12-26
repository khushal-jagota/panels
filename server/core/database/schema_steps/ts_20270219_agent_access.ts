import type { SchemaStepBody } from './contracts.ts';

/** The programs with a choice. The switch let Regular Staff answer the questions of each of them. */
const WITH_A_CHOICE = [
  'claude',
  'codex',
  'antigravity',
  'opencode',
  'kilo',
  'qoder',
  'vibe',
  'hermes_agent',
  'grok_build',
  'copilot',
  'oh_my_pi',
  'fx',
  'kimi_code',
  'cline',
  'factory_droid',
  'letta',
  'mastracode',
  'maki',
  'installed_acp',
];
/** One value for each agent program in place of one switch. No row means that nobody chose. */
export const agent_access_step: SchemaStepBody = {
  revision: 'ts_20270219_agent_access',
  apply(tx) {
    tx.run(
      "CREATE TABLE agent_access (program TEXT PRIMARY KEY, access TEXT NOT NULL CHECK (access IN ('full','ask_first')), changed_at INTEGER NOT NULL)",
    );
    for (const program of WITH_A_CHOICE)
      tx.run(
        `INSERT INTO agent_access(program,access,changed_at) SELECT '${program}','full',changed_at FROM dangerous_mode WHERE enabled=1`,
      );
    tx.run('DROP TABLE dangerous_mode');
    // The agent that wrote a content into the folder of another agent, as JSON.
    tx.run(
      'CREATE TABLE file_writers (folder TEXT NOT NULL, content_id TEXT NOT NULL, byte_count INTEGER NOT NULL, writer TEXT NOT NULL, PRIMARY KEY(folder,content_id,writer)) WITHOUT ROWID',
    );
    // Each open of a file asks which programs worked here.
    tx.run('CREATE INDEX idx_conversations_backend_key ON conversations(backend_key)');
  },
};
