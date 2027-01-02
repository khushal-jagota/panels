/** Finds the times at which events happen. Each answer about events starts here. */
import type { ReadSql } from '../../core/database/contracts.ts';
import type { Instant, TimeRange, TimeZone, When } from '../../shared/calendar.ts';
import { events_where, series_of } from '../data/events.ts';
import type { EventRow } from '../data/events.ts';
import { days_of, nearest_day, next_day } from '../logic/series.ts';
import type { SeriesDay } from '../logic/series.ts';
import { is_over, meets, range_of } from '../logic/times.ts';
import { virtual_day } from '../write.ts';

export interface OneTime {
  /** The event itself, or the one day with its own fields. */
  readonly row: EventRow;
  /** Null for an event that is no day of a series. */
  readonly series: EventRow | null;
  readonly when: When;
}
export interface Wanted {
  readonly calendar_ids: readonly string[];
  /** Null gives each series once, with its day that is nearest to now, or with its next one. */
  readonly range: TimeRange | null;
  readonly time_zone: TimeZone;
  readonly now: Instant;
  readonly not_over?: boolean;
  /** Only events with this address, as `address_key` gives it. */
  readonly guest?: string;
  readonly organizer?: string;
  fits?(row: EventRow): boolean;
}
type Parameters = (string | number)[];

export function times_of(sql: ReadSql, wanted: Wanted): OneTime[] {
  const { range, time_zone, now, not_over = false, fits = () => true } = wanted;
  const in_calendars = `EXISTS (SELECT 1 FROM json_each(e.calendar_ids) one
    WHERE one.value IN (SELECT value FROM json_each(?)))`;
  let where = `e.deleted=0 AND e.cut_off=0 AND ${in_calendars}`;
  const parameters: Parameters = [JSON.stringify(wanted.calendar_ids)];
  if (wanted.guest !== undefined) {
    where += ` AND EXISTS (SELECT 1 FROM calendar_guests g WHERE g.event_id=e.event_id
      AND g.day=e.day AND g.address=? AND g.is_guest=1)`;
    parameters.push(wanted.guest);
  }
  if (wanted.organizer !== undefined) {
    where += ' AND e.organizer=?';
    parameters.push(wanted.organizer);
  }
  let time = '';
  const times: Parameters = [];
  if (range) {
    time += ' AND e.from_at<? AND e.until_at>=?';
    times.push(range.until, range.from);
  }
  if (not_over) {
    time += ' AND e.until_at>=?';
    times.push(now);
  }
  const found = events_where(sql, where + time, [...parameters, ...times]).filter(fits);
  const has_series = new Map<string, boolean>();
  const series = new Map<string, EventRow>();
  const answer: OneTime[] = [];
  const days: EventRow[] = [];
  for (const row of found)
    if (row.day !== '') days.push(row);
    else if (row.fields.rule.length) series.set(row.event_id, row);
    else if (!in_a_series(sql, row, wanted, has_series))
      answer.push({ row, series: null, when: row.fields.when });

  // A day can stand outside of the time of its series, so its series comes along.
  const missing = [...new Set(days.map(({ event_id }) => event_id))].filter(
    (id) => !series.has(id),
  );
  const others = new Map(rows_of(sql, missing, "e.day=''").map((row) => [row.event_id, row]));
  const by_themselves = new Map<string, EventRow[]>();
  for (const row of rows_of(sql, [...series.keys(), ...others.keys()], "e.day<>''"))
    by_themselves.set(row.event_id, [...(by_themselves.get(row.event_id) ?? []), row]);

  const day_fits = new Set(days.map(({ event_id, day }) => `${event_id}\n${day}`));
  const of_series = (one: EventRow, rule_fits: boolean): void => {
    const all = by_themselves.get(one.event_id) ?? [];
    // Inside a range each day by itself was found above. Without one, its calendar and its guests count.
    const own = new Map(
      all
        .filter(({ event_id, day }) => day_fits.has(`${event_id}\n${day}`))
        .map((row) => [row.day, row]),
    );
    const as_series = series_of(
      one,
      all.map((row) => (own.has(row.day) ? row : { ...row, deleted: true })),
    );
    const asked = rule_fits ? as_series : { ...as_series, rule: [], theirs: null };
    const shown = ({ day, when }: SeriesDay): OneTime => {
      const row = own.get(day);
      return { row: row ?? virtual_day(one, when, day), series: one, when };
    };
    if (!rule_fits) {
      const times = [...own.values()].map((row) => ({ row, series: one, when: row.fields.when }));
      answer.push(...(range ? times : in_turn(times, wanted).slice(0, 1)));
    } else if (range) answer.push(...days_of(asked, range, time_zone).map(shown));
    else {
      const day = (not_over ? next_day : nearest_day)(asked, now, time_zone);
      if (day) answer.push(shown(day));
    }
  };
  for (const one of series.values()) of_series(one, true);
  for (const one of others.values()) if (!one.deleted) of_series(one, false);
  for (const row of days)
    if (!series.has(row.event_id) && !others.has(row.event_id))
      answer.push({ row, series: null, when: row.fields.when });

  return answer.filter(({ when }) => {
    const own = range_of(when, time_zone);
    return (!range || meets(own, range)) && !(not_over && is_over(own, now));
  });
}
const rows_of = (sql: ReadSql, ids: readonly string[], and: string): EventRow[] =>
  ids.length
    ? events_where(sql, `e.event_id IN (SELECT value FROM json_each(?)) AND ${and}`, [
        JSON.stringify(ids),
      ])
    : [];
/** A service can give one day as an invitation of its own, beside the series that has it too. */
function in_a_series(
  sql: ReadSql,
  { day_alone, shared_uid, account_id }: EventRow,
  { calendar_ids }: Wanted,
  known: Map<string, boolean>,
): boolean {
  if (day_alone === null || shared_uid === null) return false;
  const name = `${account_id}\n${shared_uid}\n${day_alone}`;
  let found = known.get(name);
  if (found === undefined) {
    found = events_where(
      sql,
      `e.shared_uid=? AND e.account_id=? AND e.repeats=1 AND e.deleted=0 AND NOT EXISTS
        (SELECT 1 FROM calendar_events d WHERE d.event_id=e.event_id AND d.day=? AND d.deleted=1)`,
      [shared_uid, account_id, day_alone],
    ).some((series) => series.calendar_ids.some((id) => calendar_ids.includes(id)));
    known.set(name, found);
  }
  return found;
}
/** By start with `not_over`, and else the nearest to now first. */
export function in_turn(
  times: readonly OneTime[],
  { time_zone, now, not_over }: Pick<Wanted, 'time_zone' | 'now' | 'not_over'>,
): OneTime[] {
  const start = ({ when }: OneTime): number => Date.parse(range_of(when, time_zone).from);
  const far = (one: OneTime): number =>
    not_over ? start(one) : Math.abs(start(one) - Date.parse(now));
  return times
    .map((one) => ({ one, far: far(one) }))
    .sort((a, b) => a.far - b.far)
    .map(({ one }) => one);
}
