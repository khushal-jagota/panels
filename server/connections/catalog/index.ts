import { readFileSync } from 'node:fs';
import { PlannerError } from '../../core/contracts.ts';
import type { CatalogService, ServiceCatalog } from '../../shared/connections.ts';
import { GROUPS, SUGGESTED } from './suggested.ts';
import { service_is_shown } from './shown.ts';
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
/** Each service, also a hidden one. */
export function service_catalog(): ServiceCatalog {
  return load().catalog;
}
/** What the screens and the agents get. `connected` holds the services with an account here. */
export function shown_catalog(connected: ReadonlySet<string>): ServiceCatalog {
  const { catalog } = load();
  const services = catalog.services.filter(({ service }) => service_is_shown(service, connected));
  return { ...catalog, services };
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
export function find_service(named: string, connected: ReadonlySet<string>): string {
  const { services } = shown_catalog(connected);
  const wanted = named.trim().toLowerCase();
  if (wanted.startsWith(MCP_PREFIX)) return wanted;
  const found =
    services.find(({ service }) => service === wanted) ??
    services.find(({ name, aliases }) =>
      [name, ...aliases].some((name) => name.toLowerCase() === wanted),
    );
  if (!found) throw new PlannerError('not_found', `There is no service ${named}.`);
  return found.service;
}
