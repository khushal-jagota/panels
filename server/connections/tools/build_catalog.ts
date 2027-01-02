/**
 * Writes the service list that ships with Regular Staff.
 *   node server/connections/tools/build_catalog.ts <apps.json>
 * `apps.json` is a saved copy of https://connector.oomol.com/public/v1/apps. It gives the
 * categories and the icon places. The ways to connect come from the installed connector.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { CatalogService, ServiceCatalog } from '../../shared/connections.ts';
import { IMESSAGE, PERSONAL_WHATSAPP } from '../../shared/message_replies.ts';
import { SIGN_IN_ADDRESSES } from '../catalog/sign_in_addresses.ts';
import { connector_services } from './connector_services.ts';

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
/** Services that we add to the connector. Their marks are in the last places of our icon pictures. */
const OURS: Readonly<Record<string, Omit<ListedApp, 'service'>>> = {
  [IMESSAGE]: { searchAliases: ['Apple Messages'], categories: [{ displayName: 'Communication' }] },
  [PERSONAL_WHATSAPP]: { ...listed.get('whatsapp'), searchAliases: ['Personal WhatsApp'] },
  zernio: {
    searchAliases: ['Late', 'social media', 'schedule posts'],
    categories: [{ displayName: 'Social' }],
    iconSpritePosition: { x: 2051, y: 2051 },
  },
  circleback: {
    searchAliases: ['meeting notes'],
    categories: [{ displayName: 'AI' }, { displayName: 'Productivity' }],
    iconSpritePosition: { x: 2001, y: 2051 },
  },
  googlecontacts: {
    searchAliases: ['google contacts', 'google people', 'contacts'],
    categories: [{ displayName: 'Productivity' }, { displayName: 'Communication' }],
    iconSpritePosition: { x: 1951, y: 2051 },
  },
};
const categories: string[] = [];
const services: CatalogService[] = [];
for (const { service, name, ways } of connector_services()) {
  const app = OURS[service] ?? listed.get(service);
  const position = app?.iconSpritePosition;
  services.push({
    service,
    name,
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
