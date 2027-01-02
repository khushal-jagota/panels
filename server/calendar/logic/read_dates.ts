/** Which dates the home read in a calendar. A service such as Outlook follows only some dates. */
import type { DayRange } from '../../shared/calendar.ts';
import type { CalendarRow } from '../data/accounts.ts';

type ReadDates = Pick<CalendarRow, 'complete' | 'read_from' | 'read_until' | 'read_once'>;
export const ALL_DATES: DayRange = { from: '0001-01-01', until: '9999-12-31' };

/** Null: all dates. */
export function followed_dates({ complete, read_from, read_until }: ReadDates): DayRange[] | null {
  if (read_from !== null && read_until !== null) return [{ from: read_from, until: read_until }];
  return complete ? null : [];
}
export function unread_dates(calendar: ReadDates, asked: DayRange): DayRange[] {
  const followed = followed_dates(calendar);
  return followed === null ? [] : without(asked, [...followed, ...calendar.read_once]);
}
export function without(asked: DayRange, others: readonly DayRange[]): DayRange[] {
  const left: DayRange[] = [];
  let { from } = asked;
  for (const other of together(others)) {
    if (other.until <= from) continue;
    if (other.from >= asked.until) break;
    if (other.from > from) left.push({ from, until: other.from });
    from = other.until;
  }
  if (from < asked.until) left.push({ from, until: asked.until });
  return left;
}
export function together(ranges: readonly DayRange[]): DayRange[] {
  const all: DayRange[] = [];
  for (const range of ranges.toSorted((a, b) => (a.from < b.from ? -1 : 1))) {
    const last = all.at(-1);
    if (last && range.from <= last.until)
      all[all.length - 1] = {
        from: last.from,
        until: range.until > last.until ? range.until : last.until,
      };
    else all.push({ from: range.from, until: range.until });
  }
  return all;
}
