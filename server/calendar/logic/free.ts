import type { Day, FreeTimesQuestion, Instant, TimeRange } from '../../shared/calendar.ts';
import { add_days, at_clock, meets, range_of_days, weekday_of } from './times.ts';

const by_start = (a: TimeRange, b: TimeRange): number =>
  a.from < b.from ? -1 : a.from > b.from ? 1 : 0;
/** What is left of each day beside the busy times, from now on and long enough. */
export function free_between(
  { dates, time_zone, minutes, working_hours }: FreeTimesQuestion,
  busy: readonly TimeRange[],
  now: Instant,
): TimeRange[] {
  const taken = busy.toSorted(by_start);
  const free: TimeRange[] = [];
  const add = (from: Instant, until: Instant): void => {
    const last = free.at(-1);
    if (from >= until) return;
    // Without working hours, a free time goes on over midnight.
    if (last?.until === from) free[free.length - 1] = { from: last.from, until };
    else free.push({ from, until });
  };
  for (let day: Day = dates.from; day < dates.until; day = add_days(day, 1)) {
    if (working_hours && !working_hours.weekdays.includes(weekday_of(day))) continue;
    const open = working_hours
      ? {
          from: at_clock(day, working_hours.from, time_zone),
          until: at_clock(day, working_hours.until, time_zone),
        }
      : range_of_days({ from: day, until: add_days(day, 1) }, time_zone);
    let from = open.from < now ? now : open.from;
    for (const one of taken.filter((other) => meets(other, open))) {
      add(from, one.from);
      if (one.until > from) from = one.until;
    }
    add(from, open.until);
  }
  return free.filter(({ from, until }) => Date.parse(until) - Date.parse(from) >= minutes * 60_000);
}
