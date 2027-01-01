import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type {
  AccountState,
  ApprovedScript,
  ConnectionAccount,
  ConnectionPermission,
} from '../../shared/connections.ts';

/** What an account allows is not here. Only `permissions/` reads that. */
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
  /** The login that a program of the service uses, sealed. The connector keeps every other one. */
  sealed_login: string | null;
  state: AccountState;
  stopped_at: number | null;
  checked_at: number | null;
  created_at: number;
  updated_at: number;
  /** `SavedMacRights` as JSON. Null before the first answer of the Mac. */
  mac_rights?: string | null;
}
const COLUMNS =
  'account_id,service,service_name,connector_service,mcp_address,connector_id,provider_account_id,name,auth_type,sealed_setup,sealed_login,state,stopped_at,checked_at,created_at,updated_at,mac_rights';
export function list_accounts(sql: ReadSql): AccountRow[] {
  return sql.all<AccountRow>(
    `SELECT ${COLUMNS} FROM connection_accounts ORDER BY service_name COLLATE NOCASE, created_at, account_id`,
  );
}
export function find_account(sql: ReadSql, account_id: string): AccountRow | undefined {
  return sql.get<AccountRow>(`SELECT ${COLUMNS} FROM connection_accounts WHERE account_id=?`, [
    account_id,
  ]);
}
export function read_account(sql: ReadSql, account_id: string): AccountRow {
  const row = find_account(sql, account_id);
  if (!row) throw new PlannerError('not_found', 'This account is not connected.');
  return row;
}
/** `{}` for an account from before answers were saved. */
export interface SavedMacRights {
  /** The identifier that had these rights. Null for a helper from before the new name. */
  program?: string | null;
  disk?: boolean;
  contacts?: boolean;
}
export function save_mac_rights(
  tx: TransactionSql,
  account_id: string,
  rights: SavedMacRights,
): void {
  tx.run('UPDATE connection_accounts SET mac_rights=? WHERE account_id=?', [
    JSON.stringify(rights),
    account_id,
  ]);
}
export const names_of = ({
  service,
  service_name,
  name,
}: Pick<AccountRow, 'service' | 'service_name' | 'name'>): string[] =>
  [service, service_name, name, name && `${service}:${name}`].filter((value) => value !== null);
/** An agent names an account by its ID, by the address, or by the service when it has only one. */
export function named_account<
  Row extends Pick<AccountRow, 'account_id' | 'service' | 'service_name' | 'name'>,
>(rows: readonly Row[], named: string): Row {
  const wanted = named.trim().toLowerCase();
  const exact = rows.find((row) => row.account_id === named);
  if (exact) return exact;
  const matches = rows.filter((row) =>
    names_of(row).some((value) => value.toLowerCase() === wanted),
  );
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0)
    throw new PlannerError(
      'not_found',
      `Nothing is connected as ${named}. Ask the User with \`staff service request ${JSON.stringify(named)}\`.`,
    );
  throw new PlannerError(
    'validation',
    `More than one account matches ${named}. Use one account ID.`,
    {
      accounts: matches.map(({ account_id, name }) => ({ account_id, name })),
    },
  );
}
export function public_account(
  row: AccountRow,
  permission: ConnectionPermission,
  scripts: ApprovedScript[],
): ConnectionAccount {
  return {
    account_id: row.account_id,
    service: row.service,
    service_name: row.service === 'whatsapp' ? 'WhatsApp Business Cloud API' : row.service_name,
    name: row.name,
    auth_type: row.auth_type,
    permission,
    scripts,
    state: row.state,
    stopped_at: row.stopped_at,
    updated_at: row.updated_at,
  };
}
export function insert_account(
  tx: TransactionSql,
  row: AccountRow & Record<string, string | number | null>,
): void {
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
    | 'sealed_login'
  >,
  now: number,
): void {
  tx.run(
    `UPDATE connection_accounts SET connector_service=?,mcp_address=?,connector_id=?,provider_account_id=?,name=?,
      auth_type=?,sealed_setup=?,sealed_login=?,state='active',stopped_at=NULL,checked_at=?,updated_at=? WHERE account_id=?`,
    [
      login.connector_service,
      login.mcp_address,
      login.connector_id,
      login.provider_account_id,
      login.name,
      login.auth_type,
      login.sealed_setup,
      login.sealed_login,
      now,
      now,
      account_id,
    ],
  );
}
export function keep_copied_from(
  tx: TransactionSql,
  account_id: string,
  provider_account_id: string,
  now: number,
): void {
  tx.run('UPDATE connection_accounts SET provider_account_id=?,updated_at=? WHERE account_id=?', [
    provider_account_id,
    now,
    account_id,
  ]);
}
/** False if the account got another login or was signed out during the renewal. */
export function save_renewed_login(
  tx: TransactionSql,
  row: AccountRow,
  sealed_login: string,
  now: number,
): boolean {
  const saved = tx.run(
    "UPDATE connection_accounts SET sealed_login=?,checked_at=? WHERE account_id=? AND sealed_login=? AND state='active'",
    [sealed_login, now, row.account_id, row.sealed_login],
  );
  return saved.changes === 1;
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
export function forget_check(tx: TransactionSql, account_id: string): void {
  tx.run('UPDATE connection_accounts SET checked_at=NULL WHERE account_id=?', [account_id]);
}
/** The next check then asks the service about each account that had its last check before this time. */
export function forget_checks(tx: TransactionSql, before: number): void {
  tx.run('UPDATE connection_accounts SET checked_at=NULL WHERE checked_at<=?', [before]);
}
export function delete_account(tx: TransactionSql, account_id: string): void {
  tx.run('DELETE FROM connection_accounts WHERE account_id=?', [account_id]);
}
