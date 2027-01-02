/**
 * Each night the home compares the days of each series with those of the service. If they differ,
 * the days of the service show, and the log says where. This never holds the normal reading up.
 */
import { isDeepStrictEqual } from 'node:util';
import { setImmediate as next_turn } from 'node:timers/promises';
import type { Database, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { DayRange, Instant, TimeZone } from '../../shared/calendar.ts';
import { COMPARE_HOUR, COMPARED_DAYS } from '../configuration.ts';
import type { AccountRow, CalendarRow } from '../data/accounts.ts';
import {
  days_by_themselves,
  event_at,
  save_event,
  series_of,
  with_revision,
} from '../data/events.ts';
import { days_of, is_inside } from '../logic/series.ts';
import type { SeriesDay } from '../logic/series.ts';
import { add_days, day_in, range_of, range_of_days } from '../logic/times.ts';
import type { Speak } from '../services/contracts.ts';
import { calendar_services } from '../services/index.ts';

export interface Comparing {
  readonly account: AccountRow;
  readonly database: Database;
  speak(): Speak;
  now(): Instant;
  is_closed(): boolean;
  /** False if the account is off now. */
  write(change: (tx: TransactionSql) => void, signal?: 'silent'): boolean;
  newest_mark(calendar_id: string): string | null;
  /** The next reading of this calendar is a whole one. */
  read_whole(calendar_id: string): void;
}
/** True until the next night. A calendar that is not complete yet has nothing to compare. */
export function is_compared(
  { complete, compared_at }: CalendarRow,
  now: number,
  zone: TimeZone,
): boolean {
  if (!complete) return true;
  const at = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone);
  const today = at.startOfDay().add({ hours: COMPARE_HOUR });
  const last = Temporal.ZonedDateTime.compare(at, today) < 0 ? today.subtract({ days: 1 }) : today;
  return (compared_at ?? 0) >= last.epochMilliseconds;
}
export async function compare_days(
  home: Comparing,
  calendars: readonly CalendarRow[],
  zone: TimeZone,
): Promise<void> {
  for (const calendar of calendars) {
    const { calendar_id } = calendar;
    const started = Date.parse(home.now());
    if (is_compared(calendar, started, zone)) continue;
    const today = day_in(home.now(), zone);
    const dates: DayRange = {
      from: add_days(today, -COMPARED_DAYS.before),
      until: add_days(today, COMPARED_DAYS.after),
    };
    const range = range_of_days(dates, zone);
    const series = home.database.read((sql) =>
      sql.all<{ event_id: string; outside_event_id: string }>(
        `SELECT e.event_id, c.outside_event_id FROM calendar_events e
         JOIN calendar_copies c ON c.event_id=e.event_id AND c.day=''
         WHERE c.calendar_id=? AND e.day='' AND e.repeats=1 AND e.deleted=0
           AND json_extract(e.calendar_ids,'$[0]')=? AND e.from_at<? AND e.until_at>=?`,
        [calendar_id, calendar_id, range.until, range.from],
      ),
    );
    let needs_complete = false;
    for (const one of series) {
      if (home.is_closed()) return;
      const ours = home.database.read((sql) => days_at_home(sql, one.event_id, dates));
      // The days here wait to go out, so the service cannot have them yet.
      if (!ours || ours.waits) continue;
      const answer = await calendar_services.get(home.account.service)!.their_days(home.speak(), {
        calendar_id: calendar.outside_id,
        event_id: one.outside_event_id,
        dates,
      });
      if (answer.is === 'gone') needs_complete = true;
      if (answer.is === 'signed_out' || answer.is === 'try_later') return;
      if (answer.is !== 'done') continue;
      const theirs = [...answer.days]
        .map(([day, when]): SeriesDay => ({ day, when }))
        .filter(({ when }) => is_inside(when, dates));
      if (!save_difference(home, one.event_id, dates, ours, theirs)) return;
      await next_turn();
    }
    const mark = home.newest_mark(calendar_id);
    const saved = home.write((tx) => {
      tx.run(
        `UPDATE calendar_calendars SET compared_at=?,
           mark=CASE WHEN ? THEN NULL ELSE coalesce(?,mark) END WHERE calendar_id=?`,
        [started, needs_complete ? 1 : 0, mark, calendar_id],
      );
    }, 'silent');
    if (!saved) return;
    if (needs_complete) home.read_whole(calendar_id);
  }
}
interface AtHome {
  readonly days: readonly SeriesDay[];
  /** Changes with the series and with each of its days. */
  readonly state: unknown;
  readonly waits: boolean;
}
function days_at_home(sql: ReadSql, event_id: string, dates: DayRange): AtHome | null {
  const event = event_at(sql, event_id);
  if (!event || event.deleted || !event.fields.rule.length) return null;
  const own = days_by_themselves(sql, event_id);
  const range = range_of_days(dates, 'UTC');
  return {
    days: days_of({ ...series_of(event, own), theirs: null }, range, 'UTC').filter(({ when }) =>
      is_inside(when, dates),
    ),
    state: [event, own].flat().map(({ day, deleted, cut_off, fields }) => ({
      ...{ day, deleted, cut_off, when: fields.when, rule: fields.rule },
    })),
    waits: [event, ...own].some(({ state }) => state !== 'saved'),
  };
}
const as_text = (days: readonly SeriesDay[]): string[] =>
  days
    .map(({ day, when }) => {
      const { from, until } = range_of(when, 'UTC');
      return `${day} ${when.is} ${from} ${until}`;
    })
    .sort();
function save_difference(
  home: Comparing,
  event_id: string,
  dates: DayRange,
  before: AtHome,
  theirs: readonly SeriesDay[],
): boolean {
  const is_same = isDeepStrictEqual(as_text(before.days), as_text(theirs));
  const old = home.database.read((sql) => event_at(sql, event_id)?.their_days ?? null);
  if (is_same && old === null) return true;
  return home.write((tx) => {
    const now = days_at_home(tx, event_id, dates);
    // Somebody changed the series since the question, so the answer says nothing.
    if (!now || !isDeepStrictEqual(now.state, before.state)) return;
    const event = event_at(tx, event_id)!;
    const their_days = is_same
      ? null
      : { found_at: home.now(), dates, days: theirs, ours: before.days };
    with_revision(tx, () => save_event(tx, { ...event, their_days }));
    if (is_same) return;
    const [mine, yours] = [new Set(as_text(before.days)), new Set(as_text(theirs))];
    // No title here, because the log is no place for it.
    console.warn(
      'the days of a series differ from those of its service',
      JSON.stringify({
        event_id,
        only_ours: [...mine].filter((one) => !yours.has(one)).slice(0, 5),
        only_theirs: [...yours].filter((one) => !mine.has(one)).slice(0, 5),
      }),
    );
  });
}
