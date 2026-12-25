import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { PermissionSnapshot, ToolChoice } from '../../shared/connections.ts';
import type { ConnectionScript } from '../contracts.ts';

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
export function script_is_approved(
  sql: ReadSql,
  account_id: string,
  script: Pick<ConnectionScript, 'script_id' | 'sha256'>,
): boolean {
  return (
    sql.get(
      'SELECT 1 FROM connection_script_approvals WHERE account_id=? AND script_id=? AND script_sha256=?',
      [account_id, script.script_id, script.sha256],
    ) !== undefined
  );
}
export function approve_script(
  tx: TransactionSql,
  account_id: string,
  script: Pick<ConnectionScript, 'script_id' | 'sha256'>,
  now: number,
): void {
  tx.run(
    `INSERT INTO connection_script_approvals(account_id,script_id,script_sha256,approved_at)
    VALUES(?,?,?,?) ON CONFLICT(account_id,script_id)
    DO UPDATE SET script_sha256=excluded.script_sha256,approved_at=excluded.approved_at`,
    [account_id, script.script_id, script.sha256, now],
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
