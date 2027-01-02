/**
 * What stands in a field, with its links. The other side of a link reads the same links from their
 * end. After two pages became one, a link to the old one leads to the one that stays.
 */
import type { ReadSql } from '../../core/database/contracts.ts';
import type { Value } from '../../shared/notebook.ts';
import type { ThingAddress } from '../../shared/thing_address.ts';
import type { KnownField } from './fields.ts';
import { links_at, links_of_field, links_to_pages } from './links.ts';
import { values_at, values_of_field } from './values.ts';

export interface Standing {
  readonly value: Value;
  /** In seconds. */
  readonly since: number;
}
export const same_address = (one: ThingAddress, other: ThingAddress): boolean =>
  one.kind === other.kind && one.id === other.id && one.part === other.part;

/** By page. An empty one is left out. */
export function standing_in(
  sql: ReadSql,
  { id, type }: Pick<KnownField, 'id' | 'type'>,
  page_ids: readonly string[],
  merged: ReadonlyMap<string, string>,
): Map<string, Standing> {
  const stays = (page_id: string): string => merged.get(page_id) ?? page_id;
  const found = new Map<string, Standing>();
  const add = (page_id: string, to: ThingAddress, since: number): void => {
    const before = found.get(page_id);
    const links = before?.value.is === 'links' ? before.value.to : [];
    if (links.some((one) => same_address(one, to))) return;
    const value = { is: 'links', to: [...links, to] } as const;
    found.set(page_id, { value, since: Math.max(since, links.length ? before!.since : 0) });
  };
  if (type.is === 'link_back') {
    const asked = new Set(page_ids);
    const ends = [
      ...asked,
      ...[...merged].filter(([, page_id]) => asked.has(page_id)).map(([old]) => old),
    ];
    for (const { page_id, to, since } of links_to_pages(sql, type.field_id, ends, type.list_id))
      add(stays(to.id), { kind: 'page', id: stays(page_id), part: null }, since);
    return found;
  }
  for (const { page_id, value, since } of values_of_field(sql, id, page_ids))
    found.set(page_id, { value, since });
  for (const { page_id, to, since } of links_of_field(sql, id, page_ids))
    add(page_id, to.kind === 'page' ? { ...to, id: stays(to.id) } : to, since);
  return found;
}

/** The pages of a long list. The database finds them much faster in the order of their ids. */
export interface ManyPages {
  readonly ids: readonly string[];
  /** The place in `ids` for each one of `sorted`. */
  readonly places: readonly number[];
  /** As a JSON list. */
  readonly sorted: string;
}
export function many_pages(ids: readonly string[]): ManyPages {
  const places = Array.from(ids, (_id, place) => place);
  places.sort((one, other) => (ids[one]! < ids[other]! ? -1 : 1));
  return { ids, places, sorted: JSON.stringify(places.map((place) => ids[place])) };
}
/** What stands on each page, by its place in `ids`. */
export function standing_at(
  sql: ReadSql,
  field: Pick<KnownField, 'id' | 'type'>,
  { ids, places, sorted }: ManyPages,
  merged: ReadonlyMap<string, string>,
): (Value | undefined)[] {
  if (field.type.is === 'link_back') {
    const standing = standing_in(sql, field, ids, merged);
    return ids.map((id) => standing.get(id)?.value);
  }
  const found: (Value | undefined)[] = Array.from({ length: ids.length });
  for (const { at, value } of values_at(sql, field.id, sorted)) found[places[at]!] = value;
  for (const { at, to } of links_at(sql, field.id, sorted)) {
    const place = places[at]!;
    const before = found[place];
    const links = before?.is === 'links' ? before.to : [];
    const now = to.kind === 'page' ? { ...to, id: merged.get(to.id) ?? to.id } : to;
    if (!links.some((one) => same_address(one, now)))
      found[place] = { is: 'links', to: [...links, now] };
  }
  return found;
}
