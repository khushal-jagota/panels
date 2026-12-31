/** Which service a server in a file is, and which saved account it belongs to. Home and machine. */
import { service_catalog } from './catalog/index.ts';
import { SIGN_IN_ADDRESSES } from './catalog/sign_in_addresses.ts';
import type { FoundConnectionItem } from './found_contracts.ts';

function normalize_token(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** The service of our list that signs in at this host. */
export function service_with_sign_in(host: string) {
  const listed = Object.entries(SIGN_IN_ADDRESSES).find(
    ([, address]) => new URL(address).host === host.toLowerCase(),
  );
  const entry = listed && service_catalog().services.find(({ service }) => service === listed[0]);
  return entry ? { service: entry.service, name: entry.name } : null;
}

/** Match a discovered server name or host to a known Regular Staff catalog service (if any). */
export function match_known_service(
  name: string,
  host: string | null,
): { readonly service: string; readonly name: string } | null {
  const catalog = service_catalog();
  const norm_name = normalize_token(name.replace(/^plugin:[^:]+:/i, ''));

  const at_host = host && service_with_sign_in(host);
  if (at_host) return at_host;
  if (host) {
    const lower_host = host.toLowerCase();
    if (
      lower_host === 'api.githubcopilot.com' ||
      lower_host.endsWith('.github.com') ||
      lower_host === 'github.com'
    ) {
      const gh = catalog.services.find((s) => s.service === 'github');
      if (gh) return { service: gh.service, name: gh.name };
    }
  }

  if (norm_name) {
    for (const entry of catalog.services) {
      if (
        normalize_token(entry.service) === norm_name ||
        normalize_token(entry.name) === norm_name ||
        entry.aliases.some((alias) => normalize_token(alias) === norm_name)
      ) {
        return { service: entry.service, name: entry.name };
      }
    }
  }
  return null;
}

export interface SavedAccount {
  readonly service: string;
  readonly copied_from: readonly string[];
}

/** A variable can hold another key on each computer, so its mark names the computer. */
export const found_mark = (
  { key_state, key_hash }: Pick<FoundConnectionItem, 'key_state' | 'key_hash'>,
  machine_id: string,
): string | null =>
  key_hash ? (key_state === 'in_env' ? `${machine_id}/${key_hash}` : key_hash) : null;

export type MatchedServer = Pick<
  FoundConnectionItem,
  'name' | 'host' | 'kind' | 'key_state' | 'key_hash'
>;
/** Whether the User can press Copy directly on this row. */
export function is_copyable(item: MatchedServer): boolean {
  return (
    match_known_service(item.name, item.host)?.service !== 'github' &&
    item.kind === 'remote' &&
    (item.key_state === 'in_file' ||
      item.key_state === 'in_env' ||
      item.key_state === 'in_address' ||
      // Such a server always asks for a sign-in, and its agent program keeps that login.
      (item.key_state === 'none' && !(item.host && service_with_sign_in(item.host))))
  );
}
/** The account that already gives what this server gives. A key counts only if it is the same key. */
export function account_of<Account extends SavedAccount>(
  item: MatchedServer,
  machine_id: string,
  accounts: readonly Account[],
): Account | undefined {
  const known_service = match_known_service(item.name, item.host);
  const copyable = is_copyable(item);
  const has_key = ['in_file', 'in_env', 'in_address'].includes(item.key_state);
  const mark = found_mark(item, machine_id);
  return accounts.find((account) => {
    if (mark && account.copied_from.includes(mark)) return true;
    const same_service =
      account.service === known_service?.service ||
      (item.host !== null && account.service === `mcp:${item.host}`);
    // Two keys of one server are two connections. A listed service names its person, so it has no mark.
    return (
      same_service &&
      (!copyable ||
        !has_key ||
        (item.key_state === 'in_env' && account.service === known_service?.service))
    );
  });
}
/** An old copy of a listed service goes around the permissions with each key. */
export const old_copy_of = <Account extends SavedAccount>(
  item: MatchedServer,
  machine_id: string,
  accounts: readonly Account[],
): Account | undefined => {
  const listed = match_known_service(item.name, item.host)?.service;
  return (
    account_of(item, machine_id, accounts) ?? accounts.find(({ service }) => service === listed)
  );
};
