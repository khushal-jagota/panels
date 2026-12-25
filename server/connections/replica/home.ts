import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Database } from '../../core/database/contracts.ts';
import { list_accounts } from '../accounts/data.ts';
import type { Permissions } from '../permissions/index.ts';
import type { Vault } from '../vault.ts';
import type { Replica } from './contracts.ts';
import { login_for_machine } from './what_travels.ts';

let version: string | undefined;
/** The connector does not say its version, so this reads the package that runs. */
export function connector_version(): string {
  const file = new URL('../../package.json', import.meta.resolve('@oomol-lab/open-connector'));
  return (version ??= (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version);
}

export interface ReplicaSource {
  readonly database: Database;
  readonly permissions: Pick<Permissions, 'facts' | 'dangerous_mode'>;
  readonly vault: Pick<Vault, 'saved_logins'>;
}
export function make_replica({ database, permissions, vault }: ReplicaSource): Replica {
  const { logins, mcp_services } = vault.saved_logins();
  return database.read((sql) => {
    const accounts = list_accounts(sql).flatMap((row) => {
      const { account } = permissions.facts(sql, row.account_id);
      if (!account) return [];
      const saved = logins.find(({ id }) => id === row.connector_id);
      const value =
        saved && account.state === 'active' ? login_for_machine(row.service, saved.value) : null;
      return [
        {
          ...account,
          account_id: row.account_id,
          name: row.name,
          auth_type: row.auth_type,
          updated_at: row.updated_at,
          connector_service: row.connector_service,
          is_mcp: row.mcp_address !== null,
          login: saved && value !== null ? { ...saved, value } : null,
        },
      ];
    });
    const used = new Set(accounts.map(({ connector_service }) => connector_service));
    return {
      connector_version: connector_version(),
      dangerous_mode: permissions.dangerous_mode().enabled,
      accounts,
      mcp_services: mcp_services.filter(({ service }) => used.has(String(service))),
    };
  });
}
export const replica_hash = (replica: Replica): string =>
  createHash('sha256').update(JSON.stringify(replica)).digest('hex');
