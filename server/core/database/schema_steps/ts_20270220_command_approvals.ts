import { createHash } from 'node:crypto';
import type { SchemaStepBody } from './contracts.ts';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
interface SavedStage {
  label: string;
  command?: { text: string; secret_names?: string[] };
  after_fail?: string | SavedStage[];
}
/** The commands of a saved workflow, also after a fail, as a JSON list. */
function saved_commands(json: string): string {
  const found: Array<{ name: string; sha256: string }> = [];
  const read = (stages: SavedStage[] | undefined): void => {
    for (const { label, command, after_fail } of stages ?? []) {
      if (command) {
        const names = [...(command.secret_names ?? [])].sort();
        found.push({ name: label, sha256: sha(JSON.stringify([command.text, names])) });
      }
      if (Array.isArray(after_fail)) read(after_fail);
    }
  };
  try {
    read((JSON.parse(json) as { stages?: SavedStage[] }).stages);
  } catch {
    // A workflow that does not load runs nothing.
    return '[]';
  }
  return JSON.stringify(found);
}
/** One table for each command that may run. What a home has at the update counts as allowed. */
export const command_approvals_step: SchemaStepBody = {
  revision: 'ts_20270220_command_approvals',
  apply(tx, data) {
    if (!data) throw new Error('command_approvals_step requires schema data access');
    tx.run(
      `CREATE TABLE command_approvals (approval_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('ticket_command','worker_type_command','watch_script','chart_script','service_script','built_in_script')), owner_id TEXT NOT NULL, sha256 TEXT, name TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('waiting','allowed','declined','refused')), author TEXT, program TEXT, answered_by_user INTEGER NOT NULL DEFAULT 0 CHECK (answered_by_user IN (0,1)), account_id TEXT REFERENCES connection_accounts(account_id) ON DELETE CASCADE, covers TEXT CHECK (covers IN ('reading','everything')), changed_at INTEGER NOT NULL, CHECK ((sha256 IS NULL) = (kind='built_in_script')), CHECK ((account_id IS NOT NULL) = (kind IN ('service_script','built_in_script'))), CHECK ((account_id IS NULL) = (covers IS NULL)))`,
    );
    tx.run(
      'CREATE UNIQUE INDEX command_approvals_command ON command_approvals(kind,owner_id,sha256) WHERE account_id IS NULL',
    );
    tx.run(
      'CREATE UNIQUE INDEX command_approvals_script ON command_approvals(account_id,kind,owner_id) WHERE account_id IS NOT NULL',
    );
    tx.run(
      `INSERT INTO command_approvals(approval_id,kind,owner_id,sha256,name,state,account_id,covers,changed_at)
       SELECT approval_id,CASE built_in WHEN 1 THEN 'built_in_script' ELSE 'service_script' END,script_id,script_sha256,name,'allowed',account_id,covers,approved_at
       FROM connection_script_approvals`,
    );
    tx.run('DROP TABLE connection_script_approvals');
    data.text_function('command_sha', sha);
    data.text_function('saved_commands', saved_commands);
    const allow = (kind: string, id: string, sha256: string, name: string, from: string): void =>
      tx.run(`INSERT OR IGNORE INTO command_approvals(approval_id,kind,owner_id,sha256,name,state,changed_at)
        SELECT lower(hex(randomblob(16))),'${kind}',${id},${sha256},${name},'allowed',unixepoch() FROM ${from}`);
    for (const [kind, id, table] of [
      ['ticket_command', 'id', 'tickets,json_each(saved_commands(workflow_json)) c'],
      [
        'worker_type_command',
        'worker_type',
        'worker_types,json_each(saved_commands(definition_json)) c',
      ],
    ] as const)
      allow(
        kind,
        `${table.split(',')[0]}.${id}`,
        "json_extract(c.value,'$.sha256')",
        "json_extract(c.value,'$.name')",
        table,
      );
    for (const text of ['text', 'tested_text'])
      allow(
        'watch_script',
        'id',
        `command_sha(${text})`,
        'name',
        `watch_scripts WHERE ${text} IS NOT NULL`,
      );
    allow(
      'chart_script',
      'id',
      'command_sha(active_script)',
      'name',
      'measure_sources WHERE active_script IS NOT NULL',
    );
  },
};
