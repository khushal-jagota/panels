/**
 * Values that stand in no table of the notebook: those that another part gives, and the dates of
 * things that stand in a field that links. Some move on when nobody changes anything.
 */
import type { ReadSql } from '../core/database/contracts.ts';
import type { Meaning, Value } from '../shared/notebook.ts';
import type { ThingAddress } from '../shared/thing_address.ts';
import type { Viewer } from '../things/index.ts';
import type { GivenField, LinkedDate, NotebookParts, Reading } from './contracts.ts';
import { all_facts, type KnownField } from './data/fields.ts';
import type { ManyPages } from './data/standing.ts';

/** One question and all that it reads from other parts. */
export interface Asking {
  readonly reading: Reading;
  readonly parts: NotebookParts;
}
export const asking = (sql: ReadSql, viewer: Viewer, parts: NotebookParts): Asking => ({
  reading: { sql, viewer, now: new Date() },
  parts,
});

const as_known = ({ id, name, type, choices, writer }: GivenField): KnownField => ({
  id,
  name,
  type,
  choices,
  list_id: null,
  writer,
  deleted: false,
});
export function given_field(parts: NotebookParts, id: string): KnownField | null {
  const field = parts.given_fields.find((one) => one.id === id);
  return field ? as_known(field) : null;
}
/** The fields of all pages, also those that another part gives. */
export const facts_with_given = (sql: ReadSql, parts: NotebookParts): KnownField[] => [
  ...all_facts(sql),
  ...parts.given_fields.map(as_known),
];

/** By the place of the page in the question. */
export interface HandedIn {
  readonly values: readonly (
    { readonly means: Meaning; readonly value: Value | null } | undefined
  )[];
  /** The earliest time at which one of them moves on. */
  readonly until: string | null;
}
/**
 * Null for a field whose values stand here. `standing` gives what stands in another field of the
 * same pages.
 */
export function handed_in(
  { reading, parts }: Asking,
  { id, type }: KnownField,
  { ids, places }: Pick<ManyPages, 'ids' | 'places'>,
  standing: (field_id: string) => readonly (Value | undefined)[] | null,
): HandedIn | null {
  const given = parts.given_fields.find((one) => one.id === id);
  if (given) {
    // In the order of their ids, which the database finds much faster.
    const sorted = places.map((place) => ids[place]!);
    const values = given.values(reading, sorted);
    const found = ids.map((id) => values.get(id));
    return {
      values: found.map((one) => (one?.means ? { means: one.means, value: one.value } : undefined)),
      until: earliest(found),
    };
  }
  if (type.is !== 'linked_date') return null;
  const dates = dates_of(reading, parts, standing(type.field_id) ?? []);
  return {
    values: dates.map((date) => date && { means: date.means, value: null }),
    until: earliest(dates),
  };
}
const earlier = (one: string | null, other: string | null): string | null =>
  one === null || (other !== null && other < one) ? other : one;
const earliest = (values: readonly ({ readonly until: string | null } | undefined)[]) =>
  values.reduce<string | null>((first, one) => earlier(first, one?.until ?? null), null);
/** Of two answers that both hold only for a time. */
export const first_of = (times: readonly (string | null)[]): string | null =>
  times.reduce(earlier, null);

/** The one date of each page. All things of one kind go to their part in one question. */
function dates_of(
  reading: Reading,
  parts: NotebookParts,
  standing: readonly (Value | undefined)[],
): (LinkedDate | undefined)[] {
  const asked = new Map<string, { readonly things: ThingAddress[]; readonly rows: number[] }>();
  standing.forEach((value, row) => {
    if (value?.is !== 'links') return;
    for (const thing of value.to) {
      const same_kind = asked.get(thing.kind) ?? { things: [], rows: [] };
      same_kind.things.push(thing);
      same_kind.rows.push(row);
      asked.set(thing.kind, same_kind);
    }
  });
  const found: (LinkedDate | undefined)[] = Array.from({ length: standing.length });
  for (const [kind, { things, rows }] of asked) {
    const part = Object.hasOwn(parts.linked_dates, kind) ? parts.linked_dates[kind]! : null;
    part?.dates(reading, things).forEach((date, at) => {
      const row = rows[at]!;
      if (date) found[row] = nearer(found[row], date);
    });
  }
  return found;
}
/** The next one counts. If all are over, the last one does. */
function nearer(one: LinkedDate | undefined, other: LinkedDate): LinkedDate {
  if (!one) return other;
  const [one_over, other_over] = [one.until === null, other.until === null];
  if (one_over !== other_over) return one_over ? other : one;
  const [first, last] = starts(other) < starts(one) ? [other, one] : [one, other];
  return one_over ? last : first;
}
const starts = ({ means }: LinkedDate): string => (means.is === 'day' ? means.day : means.at);
