/** Which rows pass the filters, and in which order they stand. It knows no database. */
import type { Field, FieldType, Filter, FilterTest, Meaning } from '../../shared/notebook.ts';
import { same_form } from '../../shared/contact_addresses.ts';
import type { ThingAddress } from '../../shared/thing_address.ts';

/** `ä` stands beside `a`, and capital letters do not count. */
export const folded = (words: string): string =>
  words.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
/** Of a day that comes every year. */
const without_year = (day: string): string => day.slice(5);

/** Gives the moment at which a clock in UTC shows what a clock in this zone shows at `at`. */
export type Local = (at: string) => number;
export function local_time(time_zone: string): Local {
  // Sweden writes them in this order.
  const form = new Intl.DateTimeFormat('sv-SE', {
    timeZone: time_zone,
    dateStyle: 'short',
    timeStyle: 'medium',
  });
  const offset_at = (at: number): number =>
    Date.parse(`${form.format(at).replace(' ', 'T')}Z`) - at;
  // To ask for each moment is slow in a long list, and the clock changes on few days.
  const on_day = new Map<string, number | null>();
  const offset_on = (day: string): number | null => {
    const known = on_day.get(day);
    if (known !== undefined) return known;
    const start = Date.parse(day);
    const first = offset_at(start);
    const offset = first === offset_at(start + 86_400_000) ? first : null;
    on_day.set(day, offset);
    return offset;
  };
  return (text) => {
    const at = Date.parse(text);
    const offset = offset_on(text.slice(0, 10)) ?? offset_at(at);
    return at + offset;
  };
}
/** Such as `2027-01-12 10:42`. */
export const moment_in_words = (at: string, local: Local): string =>
  new Date(local(at)).toISOString().slice(0, 16).replace('T', ' ');
/** Null for what has no day. */
export function day_in(means: Meaning | undefined, local: Local): string | null {
  if (means?.is === 'day') return means.day;
  return means?.is === 'moment' ? new Date(local(means.at)).toISOString().slice(0, 10) : null;
}

/** A new type of the field can leave a filter that does not fit it. Such a filter does not count. */
export function can_ask({ is }: FilterTest, type: FieldType): boolean {
  switch (type.is) {
    case 'text':
    case 'mail':
    case 'phone':
      return is === 'has_words';
    case 'number':
    case 'money':
      return is === 'numbers';
    case 'date':
    case 'linked_date':
      return is === 'days';
    case 'choice':
      return is === 'one_of';
    case 'check':
      return is === 'checked';
    case 'link':
    case 'link_back':
      return is === 'links_to';
  }
}
/** Undefined is an empty field. */
export function passes(
  { test, or_empty }: Filter,
  type: FieldType,
  local: Local,
): (means: Meaning | undefined) => boolean {
  if (test === null) return (means) => !or_empty || means === undefined;
  const fits = fits_test(test, type, local);
  const empty_passes = or_empty || (test.is === 'checked' && !test.checked);
  return (means) => (means === undefined ? empty_passes : fits(means));
}
function fits_test(test: FilterTest, type: FieldType, local: Local): (means: Meaning) => boolean {
  switch (test.is) {
    case 'has_words': {
      const words = folded(test.words);
      const digits = type.is === 'phone' ? digits_of(test.words) : '';
      return (means) => {
        const text =
          means.is === 'text' ? means.text : means.is === 'does_not_fit' ? means.words : null;
        if (text === null) return false;
        return digits ? digits_of(text).includes(digits) : folded(text).includes(words);
      };
    }
    case 'numbers': {
      const { from, to } = test;
      return (means) =>
        means.is === 'number' &&
        (from === null || means.number >= from) &&
        (to === null || means.number <= to);
    }
    case 'days': {
      const yearly = type.is === 'date' && type.every_year;
      const said = (day: string | null) => (day !== null && yearly ? without_year(day) : day);
      const [from, to] = [said(test.from), said(test.to)];
      // From December to January goes over the end of the year.
      const around = yearly && from !== null && to !== null && from > to;
      return (means) => {
        const day = said(day_in(means, local));
        if (day === null) return false;
        const [after, before] = [from === null || day >= from, to === null || day <= to];
        return around ? after || before : after && before;
      };
    }
    case 'one_of': {
      const ids = new Set(test.choice_ids);
      return (means) => means.is === 'choice' && ids.has(means.choice_id);
    }
    case 'checked':
      return (means) => (means.is === 'checked') === test.checked;
    case 'links_to':
      return (means) =>
        means.is === 'links' &&
        means.to.some((to) => test.things.some(({ kind, id }) => kind === to.kind && id === to.id));
  }
}
/** Without the zero or the sign that stands before a number. Empty for what is no number. */
function digits_of(words: string): string {
  const form = same_form(words);
  return 'digits' in form ? form.digits : '';
}

/**
 * What a field sorts by. Values that do not fit come after those that do, and empty ones are last,
 * in both directions.
 */
export type SortKey =
  | { readonly stands: 0; readonly by: string | number }
  | { readonly stands: 1; readonly by: string }
  | { readonly stands: 2; readonly by: '' };
export const EMPTY: SortKey = { stands: 2, by: '' };
export function sort_key(
  { type, choices }: Pick<Field, 'type' | 'choices'>,
  name_of: (thing: ThingAddress) => string,
  local: Local,
): (means: Meaning | undefined) => SortKey {
  const places = new Map(choices.map(({ id }, at) => [id, at]));
  const yearly = type.is === 'date' && type.every_year;
  const fits = (by: string | number): SortKey => ({ stands: 0, by });
  return (means) => {
    switch (means?.is) {
      case undefined:
        return EMPTY;
      case 'text':
        return fits(folded(means.text));
      case 'number':
        return fits(means.number);
      case 'day':
      case 'moment':
        if (yearly) return fits(without_year(day_in(means, local)!));
        // A whole day comes before the moments on it.
        return fits(means.is === 'day' ? Date.parse(means.day) : local(means.at));
      case 'choice':
        return fits(places.get(means.choice_id)!);
      case 'checked':
        return fits(1);
      case 'links':
        return type.is === 'link' || type.is === 'link_back'
          ? fits(folded(means.to.map(name_of).join(', ')))
          : { stands: 1, by: '' };
      case 'does_not_fit':
        return { stands: 1, by: folded(means.words) };
    }
  };
}
/** Rows with the same key keep their order. A row is its place in the list. */
export function sorted(
  rows: readonly number[],
  key: (row: number) => SortKey,
  down: boolean,
): number[] {
  const turn = down ? -1 : 1;
  const keys: SortKey[] = [];
  for (const row of rows) keys[row] = key(row);
  return [...rows].sort((a, b) => {
    const [one, other] = [keys[a]!, keys[b]!];
    if (one.stands !== other.stands) return one.stands - other.stands;
    if (one.by === other.by) return a - b;
    return one.by < other.by ? -turn : turn;
  });
}

/** The days between `from` and `to` on which this day stands, such as a birthday in each year. */
export function days_in(day: string, yearly: boolean, from: string, to: string): string[] {
  if (!yearly) return day >= from && day <= to ? [day] : [];
  const days: string[] = [];
  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
    const one = in_year(day, year);
    if (one >= from && one <= to) days.push(one);
  }
  return days;
}
/** The nearest one outside these days. */
export function day_outside(
  day: string,
  yearly: boolean,
  side: 'before' | 'after',
  edge: string,
): string | null {
  const outside = (one: string) => (side === 'before' ? one < edge : one > edge);
  if (!yearly) return outside(day) ? day : null;
  const year = Number(edge.slice(0, 4));
  const there = in_year(day, year);
  return outside(there) ? there : in_year(day, side === 'before' ? year - 1 : year + 1);
}
/** The 29 February stands on the 28 in the other years. */
function in_year(day: string, year: number): string {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const rest = without_year(day);
  return `${String(year).padStart(4, '0')}-${rest === '02-29' && !leap ? '02-28' : rest}`;
}
