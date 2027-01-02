/** The repeat rule in the form that the editor shows, if it can show it. */
import type { EditableRule, RuleLines, When } from '../../shared/calendar.ts';
import { last_day_of_rule, parts_of } from './series.ts';
import { day_in, in_zone, weekday_of } from './times.ts';

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const EVERY = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' } as const;

/** Null if something would get lost. Deleted days stand beside the rule, so they are fine. */
export function editable_rule(rule: RuleLines, when: When): EditableRule | null {
  const lines = rule.filter((line) => !/^EXDATE\b/i.test(line));
  if (lines.length !== 1 || !/^RRULE:/i.test(lines[0]!)) return null;
  const parts = new Map(parts_of(lines[0]!));
  const take = (name: string): string | undefined => {
    const value = parts.get(name);
    parts.delete(name);
    return value;
  };
  const zone = when.is === 'times' ? (when.start.time_zone ?? 'UTC') : 'UTC';
  const first = when.is === 'times' ? day_in(when.start.at, zone) : when.first;
  const every = EVERY[take('FREQ') as keyof typeof EVERY];
  const step = Number(take('INTERVAL') ?? 1);
  const [until, count] = [take('UNTIL'), take('COUNT')];
  const ends: EditableRule['ends'] =
    count !== undefined
      ? { is: 'after', times: Number(count) }
      : until !== undefined
        ? { is: 'on', last: last_day_of_rule(lines[0]!, until, when) }
        : { is: 'never' };
  const named = take('BYDAY')?.split(',');
  const week_start = take('WKST');
  const base = { every, step, weekdays: [] as number[], nth: null as number | null, ends };
  if (every === undefined) return null;
  if (every === 'week' || (every === 'day' && named)) {
    if (parts.size) return null;
    const weekdays = (named ?? [WEEKDAYS[weekday_of(first)]!]).map((name) =>
      WEEKDAYS.indexOf(name),
    );
    if (weekdays.includes(-1)) return null;
    weekdays.sort();
    if (step === 1 && weekdays.join() === '1,2,3,4,5') return { ...base, every: 'weekday' };
    // Only here does the first day of the week change the days.
    if (step > 1 && weekdays.length > 1 && week_start && week_start !== 'MO') return null;
    return every === 'week' ? { ...base, weekdays } : null;
  }
  if (every === 'day') return parts.size ? null : base;
  const date = in_zone(when.is === 'times' ? when.start.at : `${first}T00:00:00Z`, zone);
  if (every === 'year') {
    const same = Number(take('BYMONTH') ?? date.month) === date.month;
    const same_day = Number(take('BYMONTHDAY') ?? date.day) === date.day;
    return same && same_day && !named && !parts.size ? base : null;
  }
  if (!named)
    return Number(take('BYMONTHDAY') ?? date.day) === date.day && !parts.size ? base : null;
  const [, in_name, weekday] =
    /^([+-]?\d+)?([A-Z]{2})$/.exec(named.length === 1 ? named[0]! : '') ?? [];
  const nth = Number(in_name ?? take('BYSETPOS') ?? NaN);
  const fits = weekday === WEEKDAYS[weekday_of(first)] && [1, 2, 3, 4, -1].includes(nth);
  return fits && !parts.size ? { ...base, nth } : null;
}
