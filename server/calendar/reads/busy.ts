/** What our own copy knows about who is busy. */
import type { ReadSql } from '../../core/database/contracts.ts';
import type { FreeTimesQuestion, Instant, TimeRange } from '../../shared/calendar.ts';
import type { Asker } from '../../shared/identity.ts';
import { person_who_looks, seen_calendars } from '../data/accounts.ts';
import type { SeenCalendar } from '../data/accounts.ts';
import { address_key, event_at } from '../data/events.ts';
import { can_reach } from '../logic/rights.ts';
import { meets, range_of, range_of_days } from '../logic/times.ts';
import { read_event } from './events.ts';
import { times_of } from './one_time.ts';
import type { OneTime } from './one_time.ts';

export interface KnownBusy {
  readonly mine: readonly TimeRange[];
  /** By address, for each person whose calendar stands here. */
  readonly people: Readonly<Record<string, readonly TimeRange[]>>;
  /** Where the event that looks for a new time stands now, and its guests that come. */
  readonly moves: (TimeRange & { readonly guests: readonly string[] }) | null;
}
export function read_busy(
  sql: ReadSql,
  viewer: Asker,
  question: FreeTimesQuestion,
  now: Instant,
): KnownBusy {
  const { dates, time_zone, without, contact_addresses } = question;
  const range = range_of_days(dates, time_zone);
  const moved = without && read_event(sql, viewer, { ...without, time_zone }, now);
  const event = moved?.is === 'there' ? moved.event : null;
  const uid = event && event_at(sql, event.event_id)?.shared_uid;
  // The same meeting stands in the calendars of the others too.
  const is_moved = ({ row }: OneTime): boolean =>
    event !== null &&
    (row.event_id === event.event_id || (uid != null && row.shared_uid === uid)) &&
    (row.day || row.day_alone) === event.day;
  const busy_in = (calendars: readonly SeenCalendar[]): TimeRange[] => {
    const calendar_ids = calendars.map(({ calendar_id }) => calendar_id);
    const unread = new Set(days_left_out(sql, calendar_ids));
    return [
      ...times_of(sql, { calendar_ids, range, time_zone, now })
        .filter((time) => {
          const { row } = time;
          if (is_moved(time) || row.facts.cancelled) return false;
          // Nobody can say that a day is free if it could not be read.
          if (unread.has(`${row.event_id}\n${row.day}`)) return true;
          return row.fields.busy && row.fields.my_answer !== 'no';
        })
        .map(({ when }) => range_of(when, time_zone)),
      ...calendars.flatMap((calendar) => not_read_in(calendar, time_zone)),
    ]
      .filter((one) => meets(one, range))
      .sort((a, b) => (a.from < b.from ? -1 : 1));
  };
  const seen = seen_calendars(sql, person_who_looks(sql, viewer)).filter(({ fields }) =>
    can_reach(fields.access, 'busy_times'),
  );
  const people = Object.fromEntries(
    contact_addresses.flatMap((address) => {
      const key = address_key(address);
      const theirs = seen.find(
        ({ fields, complete }) =>
          complete &&
          fields.of_person?.contact_address != null &&
          address_key(fields.of_person.contact_address) === key,
      );
      return theirs ? [[address, busy_in([theirs])]] : [];
    }),
  );
  return {
    mine: busy_in(seen.filter(({ counts_as_my_time }) => counts_as_my_time)),
    people,
    moves: event && {
      ...range_of(event.when, time_zone),
      guests: event.guests
        .filter(({ answer, contact_address }) => answer !== 'no' && contact_address)
        .map(({ contact_address }) => address_key(contact_address!)),
    },
  };
}
const days_left_out = (sql: ReadSql, calendar_ids: readonly string[]): string[] =>
  sql
    .all<{ event_id: string; day: string }>(
      `SELECT DISTINCT c.event_id, l.day FROM calendar_left_out l
       JOIN calendar_copies c USING (calendar_id, outside_event_id)
       WHERE l.day<>'' AND l.calendar_id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(calendar_ids)],
    )
    .map(({ event_id, day }) => `${event_id}\n${day}`);
/** Time that the first import did not reach is not free. */
function not_read_in(calendar: SeenCalendar, zone: string): TimeRange[] {
  if (calendar.complete) return [];
  const all = { from: '0001-01-01T00:00:00Z', until: '9999-12-31T00:00:00Z' };
  const { read_from: from, read_until: until } = calendar;
  if (!from || !until) return [all];
  const read = range_of_days({ from, until }, zone);
  return [
    { from: all.from, until: read.from },
    { from: read.until, until: all.until },
  ];
}
