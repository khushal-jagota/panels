import { randomUUID } from 'node:crypto';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type {
  ApprovedScript,
  PermissionSnapshot,
  ScriptCovers,
  ToolChoice,
} from '../../shared/connections.ts';
import { find_account } from '../accounts/data.ts';
import type { BuiltInScript, ConnectionScript } from '../contracts.ts';
import type { Facts, ScriptApproval } from './logic/decide.ts';

export function read_permissions(sql: ReadSql, account_id: string): PermissionSnapshot {
  const account = sql.get<Pick<PermissionSnapshot, 'permission' | 'custom_base'>>(
    'SELECT permission,custom_base FROM connection_accounts WHERE account_id=?',
    [account_id],
  )!;
  const rows = sql.all<{ tool: string; choice: ToolChoice }>(
    'SELECT tool,choice FROM connection_tool_choices WHERE account_id=? ORDER BY tool',
    [account_id],
  );
  return {
    ...account,
    choices: Object.fromEntries(rows.map(({ tool, choice }) => [tool, choice])),
  };
}
export function write_permissions(
  tx: TransactionSql,
  account_id: string,
  value: PermissionSnapshot,
  now: number,
): void {
  tx.run(
    'UPDATE connection_accounts SET permission=?,custom_base=?,updated_at=? WHERE account_id=?',
    [value.permission, value.custom_base, now, account_id],
  );
  tx.run('DELETE FROM connection_tool_choices WHERE account_id=?', [account_id]);
  for (const [tool, choice] of Object.entries(value.choices))
    tx.run('INSERT INTO connection_tool_choices(account_id,tool,choice) VALUES(?,?,?)', [
      account_id,
      tool,
      choice,
    ]);
}
export interface ConnectionDangerousMode {
  enabled: boolean;
  changed_at: number | null;
}
export function read_dangerous_mode(sql: ReadSql): ConnectionDangerousMode {
  const row = sql.get<{ enabled: number; changed_at: number }>(
    'SELECT enabled,changed_at FROM connection_dangerous_mode WHERE id=1',
  );
  return { enabled: row?.enabled === 1, changed_at: row?.changed_at ?? null };
}
export function write_dangerous_mode(tx: TransactionSql, enabled: boolean, now: number): void {
  tx.run(
    `INSERT INTO connection_dangerous_mode(id,enabled,changed_at) VALUES(1,?,?)
    ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,changed_at=excluded.changed_at`,
    [Number(enabled), now],
  );
}
/** Everything that the rule reads of one account. */
export function read_facts(sql: ReadSql, account_id: string): Facts {
  const row = find_account(sql, account_id);
  return {
    dangerous_mode: read_dangerous_mode(sql).enabled,
    account: row
      ? {
          service: row.service,
          service_name: row.service_name,
          state: row.state,
          permissions: read_permissions(sql, account_id),
          scripts: sql
            .all<Omit<ScriptApproval, 'built_in'> & { built_in: number }>(
              `SELECT built_in,script_id,script_sha256 AS sha256,covers FROM connection_script_approvals
              WHERE account_id=? ORDER BY built_in,script_id`,
              [account_id],
            )
            .map((script) => ({ ...script, built_in: script.built_in === 1 })),
        }
      : null,
  };
}
export function approve_script(
  tx: TransactionSql,
  account_id: string,
  script: ConnectionScript | BuiltInScript,
  covers: ScriptCovers,
  now: number,
): void {
  const { built_in, script_id, sha256 } = script_key(script);
  tx.run(
    `INSERT INTO connection_script_approvals(approval_id,account_id,built_in,script_id,name,script_sha256,covers,approved_at)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(account_id,built_in,script_id)
    DO UPDATE SET name=excluded.name,script_sha256=excluded.script_sha256,covers=excluded.covers,approved_at=excluded.approved_at`,
    [randomUUID(), account_id, built_in, script_id, script.name, sha256, covers, now],
  );
}
function script_key(script: ConnectionScript | BuiltInScript) {
  return 'built_in' in script
    ? { built_in: 1, script_id: script.built_in, sha256: null }
    : { built_in: 0, script_id: script.script_id, sha256: script.sha256 };
}
export function approved_scripts(
  sql: ReadSql,
  account_id: string,
): Array<ApprovedScript & { script_id: string }> {
  return sql
    .all<Omit<ApprovedScript, 'built_in'> & { script_id: string; built_in: number }>(
      `SELECT approval_id,script_id,name,covers,built_in FROM connection_script_approvals
      WHERE account_id=? ORDER BY name COLLATE NOCASE, approval_id`,
      [account_id],
    )
    .map((row) => ({ ...row, built_in: row.built_in === 1 }));
}
export function forget_script(tx: TransactionSql, account_id: string, approval_id: string): void {
  tx.run('DELETE FROM connection_script_approvals WHERE account_id=? AND approval_id=?', [
    account_id,
    approval_id,
  ]);
}
export function forget_built_in(
  tx: TransactionSql,
  account_id: string,
  { built_in }: BuiltInScript,
): void {
  tx.run(
    'DELETE FROM connection_script_approvals WHERE account_id=? AND built_in=1 AND script_id=?',
    [account_id, built_in],
  );
}
export function forget_scripts(tx: TransactionSql, account_id: string): void {
  tx.run('DELETE FROM connection_script_approvals WHERE account_id=?', [account_id]);
}
export function save_change(
  tx: TransactionSql,
  change: { change_id: string; account_id: string; before: string; after: string; now: number },
): void {
  tx.run(
    'INSERT INTO connection_permission_changes(change_id,account_id,before_json,after_json,changed_at) VALUES(?,?,?,?,?)',
    [change.change_id, change.account_id, change.before, change.after, change.now],
  );
}
export function read_change(
  sql: ReadSql,
  change_id: string,
): { before_json: string; after_json: string } | undefined {
  return sql.get(
    'SELECT before_json,after_json FROM connection_permission_changes WHERE change_id=?',
    [change_id],
  );
}
