/** The live names of things that stand in fields. Each kind says its own. */
import type { ReadSql } from '../core/database/contracts.ts';
import type { ThingAddress } from '../shared/thing_address.ts';
import type { Kind, Viewer } from '../things/index.ts';

/** As the parts hand them in to Things. */
export type Kinds = Readonly<Record<string, Kind>>;
/** The name of the whole thing, also for a day of a series. Empty: gone, or not known. */
export function names_of(
  sql: ReadSql,
  viewer: Viewer,
  kinds: Kinds,
  things: Iterable<ThingAddress>,
): (thing: ThingAddress) => string {
  const ids = new Map<string, Set<string>>();
  for (const { kind, id } of things) ids.set(kind, (ids.get(kind) ?? new Set()).add(id));
  const names = new Map<string, string>();
  for (const [name, own] of ids) {
    const kind = Object.hasOwn(kinds, name) ? kinds[name]! : null;
    if (!kind) continue;
    const visible = [...kind.can_see(sql, viewer, [...own])];
    for (const [id, one] of kind.describe(sql, viewer, visible))
      if (one.is === 'there') names.set(`${name} ${id}`, one.name);
  }
  return ({ kind, id }) => names.get(`${kind} ${id}`) ?? '';
}
