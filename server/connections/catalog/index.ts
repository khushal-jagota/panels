import { readFileSync } from 'node:fs';
import { PlannerError } from '../../core/contracts.ts';
import type { CatalogService, ServiceCatalog } from '../../shared/connections.ts';
import { GROUPS, SUGGESTED } from './suggested.ts';
import { SIGN_IN_ADDRESSES } from './sign_in_addresses.ts';

let loaded: { catalog: ServiceCatalog; by_service: Map<string, CatalogService> } | undefined;
function load() {
  if (!loaded) {
    const text = readFileSync(new URL('./services.json', import.meta.url), 'utf8');
    const listed = JSON.parse(text) as Pick<ServiceCatalog, 'categories' | 'services'>;
    const catalog = { ...listed, suggested: SUGGESTED, groups: GROUPS };
    const by_service = new Map(catalog.services.map((service) => [service.service, service]));
    loaded = { catalog, by_service };
  }
  return loaded;
}
export function service_catalog(): ServiceCatalog {
  return load().catalog;
}
/** A service that a person added by its MCP address is `mcp:` and the host. */
const MCP_PREFIX = 'mcp:';
export function service_of_address(address: string): string {
  let url: URL | null = null;
  try {
    url = new URL(address);
  } catch {
    // The check below refuses it.
  }
  if (url?.protocol !== 'https:' && url?.hostname !== '127.0.0.1')
    throw new PlannerError('validation', 'Enter the full address. It starts with https://.');
  return MCP_PREFIX + url.host;
}
export function describe_service(service: string): {
  name: string;
  mcp_address: string | null;
  google: boolean;
} {
  if (service.startsWith(MCP_PREFIX))
    return { name: service.slice(MCP_PREFIX.length), mcp_address: null, google: false };
  const known = load().by_service.get(service);
  if (!known) throw new PlannerError('not_found', `There is no service ${service}.`);
  return {
    name: known.name,
    mcp_address: SIGN_IN_ADDRESSES[service] ?? null,
    google: known.ways.includes('google'),
  };
}
/** An agent can write "Google Calendar" or "googlecalendar". */
export function find_service(named: string): string {
  const { catalog, by_service } = load();
  const wanted = named.trim().toLowerCase();
  if (by_service.has(wanted) || wanted.startsWith(MCP_PREFIX)) return wanted;
  const found = catalog.services.find((service) =>
    [service.name, ...service.aliases].some((name) => name.toLowerCase() === wanted),
  );
  if (!found) throw new PlannerError('not_found', `There is no service ${named}.`);
  return found.service;
}
