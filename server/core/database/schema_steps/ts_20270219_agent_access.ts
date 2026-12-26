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
    // The other agents whose file a page of a Manager shows, as JSON.
    tx.run('ALTER TABLE manager_page_html ADD COLUMN writers TEXT');
  },
};
