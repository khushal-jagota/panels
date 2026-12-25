import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type {
  AccountState,
  ConnectionAccount,
  ConnectionPermission,
  PermissionSnapshot,
  ToolChoice,
} from '../shared/connections.ts';

export interface AccountRow {
  account_id: string;
  service: string;
  service_name: string;
  /** The connector's own name for the service. An MCP address has its own. */
  connector_service: string;
  mcp_address: string | null;
  connector_id: string | null;
  /** Null when the service does not say whose account it is. */
  provider_account_id: string | null;
  name: string | null;
  auth_type: string;
  /** The ID and secret that the person made at the service, sealed. */
  sealed_setup: string | null;
  permission: ConnectionPermission;
  custom_base: PermissionSnapshot['custom_base'];
  state: AccountState;
  stopped_at: number | null;
  checked_at: number | null;
  created_at: number;
  updated_at: number;
}
export function list_accounts(sql: ReadSql): AccountRow[] {
  return sql.all<AccountRow>(
    'SELECT * FROM connection_accounts ORDER BY service_name COLLATE NOCASE, created_at, account_id',
  );
}
export function find_account(sql: ReadSql, account_id: string): AccountRow | undefined {
  return sql.get<AccountRow>('SELECT * FROM connection_accounts WHERE account_id=?', [account_id]);
}
export function read_account(sql: ReadSql, account_id: string): AccountRow {
  const row = find_account(sql, account_id);
  if (!row) throw new PlannerError('not_found', 'This account is not connected.');
  return row;
}
/** An agent names an account by its ID, by the address, or by the service when it has only one. */
export function resolve_account(sql: ReadSql, named: string): AccountRow {
  const rows = list_accounts(sql);
  const wanted = named.trim().toLowerCase();
  const exact = rows.find((row) => row.account_id === named);
  if (exact) return exact;
  const matches = rows.filter((row) =>
    [row.service, row.service_name, row.name, row.name && `${row.service}:${row.name}`].some(
      (value) => value?.toLowerCase() === wanted,
    ),
  );
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0)
    throw new PlannerError(
      'not_found',
      `Nothing is connected as ${named}. Ask the User with \`panels service request ${JSON.stringify(named)}\`.`,
    );
  throw new PlannerError(
    'validation',
    `More than one account matches ${named}. Use one account ID.`,
    {
      accounts: matches.map(({ account_id, name }) => ({ account_id, name })),
    },
  );
}
export function public_account(row: AccountRow): ConnectionAccount {
  return {
    account_id: row.account_id,
    service: row.service,
    service_name: row.service_name,
    name: row.name,
    auth_type: row.auth_type,
    permission: row.permission,
    state: row.state,
    stopped_at: row.stopped_at,
    updated_at: row.updated_at,
  };
}
export function insert_account(tx: TransactionSql, row: AccountRow): void {
  const columns = Object.keys(row);
  tx.run(
    `INSERT INTO connection_accounts(${columns.join()}) VALUES(${columns.map(() => '?').join()})`,
    Object.values(row),
  );
}
export function use_login(
  tx: TransactionSql,
  account_id: string,
  login: Pick<
    AccountRow,
    | 'connector_service'
    | 'mcp_address'
    | 'connector_id'
    | 'provider_account_id'
    | 'name'
    | 'auth_type'
    | 'sealed_setup'
  >,
  now: number,
): void {
  tx.run(
    `UPDATE connection_accounts SET connector_service=?,mcp_address=?,connector_id=?,provider_account_id=?,name=?,
      auth_type=?,sealed_setup=?,state='active',stopped_at=NULL,checked_at=?,updated_at=? WHERE account_id=?`,
    [
      login.connector_service,
      login.mcp_address,
      login.connector_id,
      login.provider_account_id,
      login.name,
      login.auth_type,
      login.sealed_setup,
      now,
      now,
      account_id,
    ],
  );
}
export function stop_account(tx: TransactionSql, account_id: string, now: number): void {
  tx.run(
    "UPDATE connection_accounts SET state='signed_out',stopped_at=?,updated_at=? WHERE account_id=? AND state='active'",
    [now, now, account_id],
  );
}
export function mark_checked(tx: TransactionSql, account_id: string, now: number): void {
  tx.run('UPDATE connection_accounts SET checked_at=? WHERE account_id=?', [now, account_id]);
}
export function delete_account(tx: TransactionSql, account_id: string): void {
  tx.run('DELETE FROM connection_accounts WHERE account_id=?', [account_id]);
}
export function read_permissions(sql: ReadSql, account: AccountRow): PermissionSnapshot {
  const rows = sql.all<{ tool: string; choice: ToolChoice }>(
    'SELECT tool,choice FROM connection_tool_choices WHERE account_id=? ORDER BY tool',
    [account.account_id],
  );
  return {
    permission: account.permission,
    custom_base: account.custom_base,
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
  script: { script_id: string; sha256: string },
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
  script: { script_id: string; sha256: string },
  now: number,
): void {
  tx.run(
    `INSERT INTO connection_script_approvals(account_id,script_id,script_sha256,approved_at)
    VALUES(?,?,?,?) ON CONFLICT(account_id,script_id)
    DO UPDATE SET script_sha256=excluded.script_sha256,approved_at=excluded.approved_at`,
    [account_id, script.script_id, script.sha256, now],
  );
}
