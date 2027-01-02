/** The connected accounts of one service. Other areas ask here and never read the table. */
import type { ReadSql } from '../core/database/contracts.ts';
import type { AccountState } from '../shared/connections.ts';
import { service_catalog } from './catalog/index.ts';
import { list_accounts } from './accounts/data.ts';

export interface ConnectedAccount {
  readonly account_id: string;
  /** The name of the person or the company at the service. Null before the first sign-in. */
  readonly name: string | null;
  readonly state: AccountState;
}
/** The first account that the person connected stands first. */
export function connected_accounts(sql: ReadSql, service: string): ConnectedAccount[] {
  return list_accounts(sql)
    .filter((row) => row.service === service)
    .map(({ account_id, name, state }) => ({ account_id, name, state }));
}

/** Account choices for a job across several services. */
export function job_accounts(sql: ReadSql) {
  return sql.all<{
    account_id: string;
    service: string;
    state: AccountState;
    name: string | null;
    service_name: string;
  }>(
    'SELECT account_id,service,state,name,service_name FROM connection_accounts ORDER BY created_at,account_id',
  );
}

export const catalog_ids = () => new Set(service_catalog().services.map((s) => s.service));
