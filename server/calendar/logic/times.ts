/** Days, clocks and zones. All else in the calendar asks here. */
/// <reference types="temporal-spec/global" />
import type { Day, DayRange, Instant, TimeRange, TimeZone, When } from '../../shared/calendar.ts';

/** Later than each event. It stands at a series without an end, so that text can be compared. */
export const NO_END: Instant = '9999-12-31T00:00:00Z';

export const instant_text = (at: Temporal.Instant | Temporal.ZonedDateTime): Instant =>
  ('toInstant' in at ? at.toInstant() : at).toString({ smallestUnit: 'second' });
export const in_zone = (at: Instant, zone: TimeZone): Temporal.ZonedDateTime =>
  Temporal.Instant.from(at).toZonedDateTimeISO(zone);
/** What the clock shows there, such as `2027-01-12T11:00`. */
export const clock_in = (at: Instant, zone: TimeZone): string =>
  in_zone(at, zone).toPlainDateTime().toString({ smallestUnit: 'minute' });
export const day_in = (at: Instant, zone: TimeZone): Day =>
  in_zone(at, zone).toPlainDate().toString();
export const midnight = (day: Day, zone: TimeZone): Instant =>
  instant_text(Temporal.PlainDate.from(day).toZonedDateTime(zone));
export const at_clock = (day: Day, clock: string, zone: TimeZone): Instant =>
  instant_text(Temporal.PlainDateTime.from(`${day}T${clock}`).toZonedDateTime(zone));
export const add_days = (day: Day, count: number): Day =>
  Temporal.PlainDate.from(day).add({ days: count }).toString();
export const days_apart = (from: Day, until: Day): number =>
  Temporal.PlainDate.from(from).until(until).days;
/** 0 is Sunday. */
export const weekday_of = (day: Day): number => Temporal.PlainDate.from(day).dayOfWeek % 7;
export const add_seconds = (at: Instant, seconds: number): Instant =>
  instant_text(Temporal.Instant.from(at).add({ seconds }));
export const seconds_between = (from: Instant, until: Instant): number =>
  (Date.parse(until) - Date.parse(from)) / 1000;

const known = new Map<string, boolean>();
/** A name that we do not know counts as none. */
export function known_zone(name: string | null | undefined): TimeZone | null {
  if (!name) return null;
  let is_known = known.get(name);
  if (is_known === undefined) {
    try {
      Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(name);
      is_known = true;
    } catch {
      is_known = false;
    }
    known.set(name, is_known);
  }
  return is_known ? name : null;
}

export const range_of_days = ({ from, until }: DayRange, zone: TimeZone): TimeRange => ({
  from: midnight(from, zone),
  until: midnight(until, zone),
});
/** Whole days have no zone, so they stand in the zone of who looks. */
export const range_of = (when: When, zone: TimeZone): TimeRange =>
  when.is === 'times'
    ? { from: when.start.at, until: when.end.at }
    : range_of_days({ from: when.first, until: when.until }, zone);
/** The same in each zone, so it can be too wide for whole days. */
export const widest_range = (when: When): TimeRange =>
  when.is === 'times'
    ? { from: when.start.at, until: when.end.at }
    : {
        from: add_seconds(`${when.first}T00:00:00Z`, -14 * 3600),
        until: add_seconds(`${when.until}T00:00:00Z`, 12 * 3600),
      };
/** An event with no length counts at its start. */
export const meets = (one: TimeRange, other: TimeRange): boolean =>
  one.from < other.until && (one.until > other.from || one.from === other.from);
/** An event that starts now is not over, also if it has no length. */
export const is_over = ({ from, until }: TimeRange, now: Instant): boolean =>
  until <= now && from < now;
