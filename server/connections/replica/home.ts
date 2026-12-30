import { message_service } from '../../shared/message_replies.ts';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Database } from '../../core/database/contracts.ts';
import { list_accounts } from '../accounts/data.ts';
import { service_catalog } from '../catalog/index.ts';
import type { ServiceProgram } from '../contracts.ts';
import type { Permissions } from '../permissions/index.ts';
import type { Vault } from '../vault.ts';
import type { Replica } from './contracts.ts';
import { login_for_machine } from './what_travels.ts';

let version: string | undefined;
/**
 * The package that runs, because the connector does not say its version, and the names of the
 * services. A release can add a service of our own without a new package.
 */
export function connector_version(): string {
  return (version ??= read_version());
}
function read_version(): string {
  const file = new URL('../../package.json', import.meta.resolve('@oomol-lab/open-connector'));
  const { version } = JSON.parse(readFileSync(file, 'utf8')) as { version: string };
  const services = service_catalog().services.map(({ service }) => service);
  const names = createHash('sha256').update(services.sort().join()).digest('hex');
  return `${version}-${names.slice(0, 12)}`;
}

export interface ReplicaSource {
  readonly database: Database;
  readonly permissions: Pick<Permissions, 'facts' | 'dangerous_mode'>;
  readonly vault: Pick<Vault, 'saved_logins' | 'unseal'>;
  readonly programs: Readonly<
    Record<string, Pick<ServiceProgram, 'facts_for_machine' | 'for_the_home_only'>>
  >;
}
/**
 * Null if there are accounts but no logins at all. The old home is so after a move, and a copy of
 * that would take the logins from every machine.
 */
export function make_replica(
  { database, permissions, vault, programs }: ReplicaSource,
  machine_id: string,
): Replica | null {
  const { logins, mcp_services } = vault.saved_logins();
  const copied_programs = Object.entries(programs).flatMap(([service, program]) =>
    program.facts_for_machine ? [{ service, facts: program.facts_for_machine.bind(program) }] : [],
  );
  const dangerous_mode = permissions.dangerous_mode().enabled;
  return database.read((sql) => {
    // An account that only the home uses is no fact for another machine.
    const rows = list_accounts(sql).filter(
      ({ service }) => !(Object.hasOwn(programs, service) && programs[service]!.for_the_home_only),
    );
    if (
      !logins.length &&
      rows.some(({ state, connector_id }) => state === 'active' && connector_id)
    )
      return null;
    const accounts = rows.flatMap((row) => {
      if (message_service(row.service)) return [];
      const { account } = permissions.facts(sql, row.account_id);
      if (!account) return [];
      const saved = logins.find(({ id }) => id === row.connector_id);
      const value =
        saved && account.state === 'active' && !Object.hasOwn(programs, row.service)
          ? login_for_machine(row.service, saved.value)
          : null;
      return [
        {
          ...account,
          account_id: row.account_id,
          name: row.name,
          auth_type: row.auth_type,
          updated_at: row.updated_at,
          connector_service: row.connector_service,
          mcp_address: row.mcp_address,
          login: saved && value !== null ? { ...saved, value } : null,
          program_login:
            account.state === 'active' &&
            row.sealed_login &&
            copied_programs.some(({ service }) => service === row.service)
              ? vault.unseal(row.sealed_login)
              : null,
        },
      ];
    });
    const used = new Set(accounts.map(({ connector_service }) => connector_service));
    return {
      connector_version: connector_version(),
      dangerous_mode,
      accounts,
      mcp_services: mcp_services.filter(({ service }) => used.has(String(service))),
      programs: Object.fromEntries(
        copied_programs.map(({ service, facts }) => [service, facts(sql, machine_id)]),
      ),
    };
  });
}
export const replica_hash = (replica: Replica): string =>
  createHash('sha256').update(JSON.stringify(replica)).digest('hex');
