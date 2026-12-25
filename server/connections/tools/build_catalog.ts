/**
 * Writes the service list that ships with Regular Staff.
 *   node server/connections/tools/build_catalog.ts <apps.json>
 * `apps.json` is a saved copy of https://connector.oomol.com/public/v1/apps. It gives the
 * categories and the icon places. The ways to connect come from the installed connector.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConnectorAssetDirectory } from '@oomol-lab/open-connector';
import type { CatalogService, ConnectWay, ServiceCatalog } from '../../shared/connections.ts';
import { SIGN_IN_ADDRESSES } from '../catalog/sign_in_addresses.ts';

interface Provider {
  service: string;
  displayName: string;
  auth: Array<{ type: string; authorizationUrl?: string }>;
}
interface ListedApp {
  service: string;
  searchAliases?: string[];
  categories?: Array<{ displayName: string }>;
  iconSpritePosition?: { x: number; y: number };
}
const listed = new Map(
  (JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { data: ListedApp[] }).data.map((app) => [
    app.service,
    app,
  ]),
);
const folder = join(getConnectorAssetDirectory(), 'catalog', 'apps');
const categories: string[] = [];
const services: CatalogService[] = [];
for (const file of readdirSync(folder).sort()) {
  const provider = JSON.parse(readFileSync(join(folder, file), 'utf8')) as Provider;
  const ways = connect_ways(provider);
  // A few public services need no account, so there is nothing to connect.
  if (ways.length === 0) continue;
  const app = listed.get(provider.service);
  const position = app?.iconSpritePosition;
  services.push({
    service: provider.service,
    name: provider.displayName,
    aliases: app?.searchAliases ?? [],
    categories: (app?.categories ?? []).map(({ displayName }) => {
      if (!categories.includes(displayName)) categories.push(displayName);
      return categories.indexOf(displayName);
    }),
    icon: position ? [position.x, position.y] : null,
    ways,
  });
}
services.sort((a, b) => a.name.localeCompare(b.name, 'en'));
for (const service of Object.keys(SIGN_IN_ADDRESSES))
  if (!services.some((known) => known.service === service))
    throw new Error(`No service has the sign-in address of ${service}`);
const catalog: Pick<ServiceCatalog, 'categories' | 'services'> = { categories, services };
writeFileSync(
  fileURLToPath(new URL('../catalog/services.json', import.meta.url)),
  `{"categories":${JSON.stringify(categories)},"services":[\n${catalog.services
    .map((service) => JSON.stringify(service))
    .join(',\n')}\n]}\n`,
);
console.log(`${services.length} services, ${categories.length} categories`);

function connect_ways({ service, auth }: Provider): ConnectWay[] {
  const has = (type: string): boolean => auth.some((way) => way.type === type);
  const own_app = auth.find((way) => way.type === 'oauth2');
  const ways: ConnectWay[] = [];
  if (service === 'github') ways.push('github');
  else if (own_app?.authorizationUrl?.startsWith('https://accounts.google.com/'))
    ways.push('google');
  if (service in SIGN_IN_ADDRESSES) ways.push('sign_in');
  if (has('api_key') || has('custom_credential')) ways.push('key');
  if (own_app && !ways.includes('google') && !ways.includes('github')) ways.push('service_setup');
  return ways;
}
