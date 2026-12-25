import type { CatalogService, ServiceCatalog } from "../../../../server/shared/connections";
import { fetchJson } from "../api";

export type Catalog = ServiceCatalog & { byId: ReadonlyMap<string, CatalogService> };
export async function readServiceCatalog(): Promise<Catalog> {
  const catalog = await fetchJson<ServiceCatalog>("/api/connections/catalog");
  return { ...catalog, byId: new Map(catalog.services.map(service => [service.service, service])) };
}

export function findServices(catalog: Catalog, { search, category, connected }: {
  search: string;
  /** Null shows the popular services that are not connected. */
  category: string | null;
  connected: ReadonlySet<string>;
}): CatalogService[] {
  const { services, byId, suggested, groups } = catalog;
  const wellKnown = new Set([...suggested, ...groups.flatMap(group => group.first)]);
  const words = search.trim().toLowerCase();
  if (words) {
    const rank = (item: CatalogService) => (item.name.toLowerCase().startsWith(words) ? 0 : 2) + (wellKnown.has(item.service) ? 0 : 1);
    return services.filter(item => [item.name, ...item.aliases].some(name => name.toLowerCase().includes(words)))
      .sort((a, b) => rank(a) - rank(b));
  }
  const known = (ids: readonly string[]) => ids.flatMap(id => byId.get(id) ?? []);
  if (category === null) {
    const popular = new Set(suggested);
    return [...known(suggested), ...services.filter(item => !popular.has(item.service))].filter(item => !connected.has(item.service));
  }
  const first = known(groups.find(group => group.name === category)?.first ?? []);
  const at = catalog.categories.indexOf(category);
  return [...first, ...services.filter(item => item.categories.includes(at) && !first.includes(item))];
}
