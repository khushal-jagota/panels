import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { scripts_of_account } from '../../command_approvals/data.ts';
import type { PermissionSnapshot, ToolChoice } from '../../shared/connections.ts';
import { find_account } from '../accounts/data.ts';
import type { Facts } from './logic/decide.ts';

export function read_permissions(sql: ReadSql, account_id: string): PermissionSnapshot {
  const { custom_tools, ...account } = sql.get<
    Pick<PermissionSnapshot, 'permission' | 'custom_base'> & { custom_tools: string | null }
  >('SELECT permission,custom_base,custom_tools FROM connection_accounts WHERE account_id=?', [
    account_id,
  ])!;
  const rows = sql.all<{ tool: string; choice: ToolChoice }>(
    'SELECT tool,choice FROM connection_tool_choices WHERE account_id=? ORDER BY tool',
    [account_id],
  );
  return {
    ...account,
    ...(custom_tools === null ? {} : { custom_tools: JSON.parse(custom_tools) as string[] }),
    choices: Object.fromEntries(rows.map(({ tool, choice }) => [tool, choice])),
  };
}
export function needs_list(sql: ReadSql, id: string): boolean {
  return !!sql.get(
    "SELECT 1 FROM connection_accounts WHERE account_id=? AND custom_base='none' AND custom_tools IS NULL",
    [id],
  );
}
export function save_list(tx: TransactionSql, id: string, tools: string[]): void {
  tx.run(
    "UPDATE connection_accounts SET custom_tools=? WHERE account_id=? AND custom_base='none' AND custom_tools IS NULL",
    [JSON.stringify(tools), id],
  );
}
export function awaiting_lists(sql: ReadSql): string[] {
  return sql
    .all<{ account_id: string }>(
      "SELECT account_id FROM connection_accounts WHERE custom_base='none' AND custom_tools IS NULL",
    )
    .map((row) => row.account_id);
}
export function write_permissions(
  tx: TransactionSql,
  account_id: string,
  value: PermissionSnapshot,
  now: number,
): void {
  tx.run(
    'UPDATE connection_accounts SET permission=?,custom_base=?,custom_tools=?,updated_at=? WHERE account_id=?',
    [
      value.permission,
      value.custom_base,
      value.custom_tools ? JSON.stringify(value.custom_tools) : null,
      now,
      account_id,
    ],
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
          scripts: scripts_of_account(sql, account_id),
        }
      : null,
  };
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
