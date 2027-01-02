/**
 * What stands in a field, with its links. The other side of a link reads the same links from their
 * end. After two pages became one, a link to the old one leads to the one that stays.
 */
import type { ReadSql } from '../../core/database/contracts.ts';
import type { Value } from '../../shared/notebook.ts';
import type { ThingAddress } from '../../shared/thing_address.ts';
import type { KnownField } from './fields.ts';
import { field_has_links, links_of_field, links_to_pages } from './links.ts';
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

/**
 * The same for a long list: what stands at each place of `page_ids`. To copy the ids out of the
 * database and to look for them again takes most of the time, so the places come back and not the
 * ids.
 */
export function standing_at(
  sql: ReadSql,
  field: Pick<KnownField, 'id' | 'type'>,
  page_ids: readonly string[],
  ids_as_json: string,
  merged: ReadonlyMap<string, string>,
): (Value | undefined)[] {
  const found: (Value | undefined)[] = Array.from({ length: page_ids.length });
  if (field.type.is === 'link_back' || field_has_links(sql, field.id)) {
    const standing = standing_in(sql, field, page_ids, merged);
    page_ids.forEach((id, at) => (found[at] = standing.get(id)?.value));
    return found;
  }
  values_at(sql, field.id, ids_as_json, (at, value) => (found[at] = value));
  return found;
}
