/** Two plain reads for other parts: the dates of linked events, and the guests for a search. */
import type { ReadSql } from '../../core/database/contracts.ts';
import type { Instant } from '../../shared/calendar.ts';
import type { Asker } from '../../shared/identity.ts';
import type { DateOfEvent, EventDay, KnownGuest } from '../contracts.ts';
import { home_time_zone, person_who_looks } from '../data/accounts.ts';
import { events_where, series_of } from '../data/events.ts';
import type { EventRow } from '../data/events.ts';
import { as_start, days_of, last_day, next_day } from '../logic/series.ts';
import { add_seconds, is_over, range_of } from '../logic/times.ts';

const GONE: DateOfEvent = { when: null, holds_until: null };
/** One answer for each, in the same order. */
export function read_dates(
  sql: ReadSql,
  viewer: Asker,
  asked: readonly EventDay[],
  now: Instant,
): DateOfEvent[] {
  const zone = home_time_zone(sql, person_who_looks(sql, viewer));
  const rows = new Map<string, EventRow[]>();
  const ids = JSON.stringify([...new Set(asked.map(({ event_id }) => event_id))]);
  for (const row of events_where(sql, 'e.event_id IN (SELECT value FROM json_each(?))', [ids]))
    rows.set(row.event_id, [...(rows.get(row.event_id) ?? []), row]);
  return asked.map(({ event_id, day }) => {
    const all = rows.get(event_id) ?? [];
    const event = all.find((row) => row.day === '');
    const days = all.filter((row) => row.day !== '');
    if (event?.deleted) return GONE;
    const own = days.filter((row) => !row.deleted && !row.cut_off);
    let when: DateOfEvent['when'] | undefined;
    if (event && !event.fields.rule.length)
      when = day === null || day === event.day_alone ? event.fields.when : null;
    else if (day !== null) {
      when = own.find((row) => row.day === day)?.fields.when;
      if (!when && event) {
        const at = as_start(day);
        const range = { from: add_seconds(at, -1), until: add_seconds(at, 1) };
        const series = { ...series_of(event, days), changed: [] };
        const theirs = series.theirs?.days.find((one) => one.day === day);
        const is_out = series.deleted.has(day);
        when = is_out
          ? undefined
          : (theirs ?? days_of(series, range, 'UTC').find((one) => one.day === day))?.when;
      }
    } else if (event) {
      const series = series_of(event, days);
      when = (next_day(series, now, zone) ?? last_day(series, now, zone))?.when;
    } else {
      // Days whose series never came.
      const sorted = own
        .map(({ fields }) => fields.when)
        .sort((a, b) => (range_of(a, zone).from < range_of(b, zone).from ? -1 : 1));
      when = sorted.find((one) => !is_over(range_of(one, zone), now)) ?? sorted.at(-1);
    }
    if (!when) return GONE;
    const range = range_of(when, zone);
    // An event with no length holds for the one second in which it starts.
    const end = range.until > range.from ? range.until : add_seconds(range.from, 1);
    return { when, holds_until: is_over(range, now) ? null : end };
  });
}

interface GuestLine {
  readonly address: string;
  readonly contact_address: string;
  readonly last: string | null;
}
/** Everybody who stands on an event, each address once. Rooms have no row. */
export function read_guests(sql: ReadSql, viewer: Asker, now: Instant): KnownGuest[] {
  const zone = home_time_zone(sql, person_who_looks(sql, viewer));
  const there = 'JOIN calendar_events e USING (event_id, day) WHERE e.deleted=0 AND e.cut_off=0';
  const lines = sql.all<GuestLine>(
    `SELECT g.address, g.shown_address AS contact_address, max(CASE WHEN e.repeats=0
       AND e.cancelled=0 AND e.until_at<=? AND e.from_at<? THEN e.from_at ELSE '' END) AS last
     FROM calendar_guests g ${there} GROUP BY g.address`,
    [now, now],
  );
  // The newest name counts, and a guest without one never hides it.
  const names = new Map(
    sql
      .all<{ address: string; name: string }>(
        `SELECT g.address, g.name, max(e.from_at) FROM calendar_guests g ${there}
         AND g.name IS NOT NULL GROUP BY g.address`,
      )
      .map(({ address, name }) => [address, name]),
  );
  const last = new Map(lines.map(({ address, last: at }) => [address, at ?? '']));
  const series = new Map<string, EventRow[]>();
  for (const row of events_where(
    sql,
    `e.event_id IN (SELECT event_id FROM calendar_events WHERE repeats=1 AND deleted=0 AND from_at<?)`,
    [now],
  ))
    series.set(row.event_id, [...(series.get(row.event_id) ?? []), row]);
  const on_series = new Map<string, string[]>();
  for (const { event_id, address } of sql.all<{ event_id: string; address: string }>(
    `SELECT g.event_id, g.address FROM calendar_guests g ${there} AND e.repeats=1 AND e.cancelled=0`,
  ))
    on_series.set(event_id, [...(on_series.get(event_id) ?? []), address]);
  for (const [event_id, addresses] of on_series) {
    const rows = series.get(event_id);
    const event = rows?.find(({ day }) => day === '');
    if (!event) continue;
    // A changed day has guests of its own, and the first read counted them.
    const days = rows!.filter(({ day }) => day !== '').map((row) => ({ ...row, deleted: true }));
    const day = last_day(series_of(event, days), now, zone);
    const at = day && range_of(day.when, zone).from;
    if (at) for (const one of addresses) if (at > last.get(one)!) last.set(one, at);
  }
  return lines.map(({ address, contact_address }) => ({
    contact_address,
    name: names.get(address) ?? null,
    last_event_at: last.get(address) || null,
  }));
}
