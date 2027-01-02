import { Temporal } from '@js-temporal/polyfill';
import type { When } from '../../../shared/calendar.ts';
// Unicode CLDR 49.1, supplemental/windowsZones.json, world defaults (001). See UNICODE-LICENSE.txt.
import zones from './windows-zones.json' with { type: 'json' };

export function zone(name?: string): string | null {
  if (!name) return null;
  if (name === 'UTC') return name;
  if (Object.hasOwn(zones, name)) return zones[name as keyof typeof zones];
  try {
    return new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}
export const utc = (value: string) =>
  Temporal.Instant.from(value).toString({ smallestUnit: 'second' });
export const local = (at: string, tz: string) =>
  Temporal.Instant.from(at)
    .toZonedDateTimeISO(tz)
    .toPlainDateTime()
    .toString({ smallestUnit: 'second' });
export const plus = (day: string, days: number) =>
  Temporal.PlainDate.from(day).add({ days }).toString();
export function instant(clock: string, tz: string) {
  if (/(Z|[+-]\d\d:\d\d)$/i.test(clock)) return utc(clock);
  return utc(Temporal.PlainDateTime.from(clock).toZonedDateTime(tz).toInstant().toString());
}
export interface Clock {
  dateTime: string;
  timeZone: string;
}
export function time(c: Clock) {
  const tz = zone(c.timeZone);
  if (!tz) throw Error('Outlook returned an unknown clock zone.');
  return instant(c.dateTime, tz);
}
export function read_when(event: {
  start: Clock;
  end: Clock;
  isAllDay?: boolean;
  originalStartTimeZone?: string;
  originalEndTimeZone?: string;
  recurrence?: { range: { recurrenceTimeZone?: string } } | null;
}): When {
  const moment = (c: Clock, name?: string) => ({
    at: time(c),
    time_zone: zone(name) ?? zone(c.timeZone),
  });
  if (event.isAllDay)
    return {
      is: 'whole_days',
      first: Temporal.PlainDate.from(event.start.dateTime.slice(0, 10)).toString(),
      until: Temporal.PlainDate.from(event.end.dateTime.slice(0, 10)).toString(),
    };
  return {
    is: 'times',
    start: moment(
      event.start,
      event.recurrence?.range.recurrenceTimeZone || event.originalStartTimeZone,
    ),
    end: moment(event.end, event.originalEndTimeZone),
  };
}
export function clock(at: string, tz?: string | null): Clock {
  return { dateTime: local(at, tz ?? 'UTC'), timeZone: tz ?? 'UTC' };
}
export function clocks(when: When) {
  if (when.is === 'whole_days')
    return {
      start: { dateTime: when.first + 'T00:00:00', timeZone: 'UTC' },
      end: { dateTime: when.until + 'T00:00:00', timeZone: 'UTC' },
      isAllDay: true,
    };
  return {
    start: clock(when.start.at, when.start.time_zone),
    end: clock(when.end.at, when.end.time_zone),
    isAllDay: false,
  };
}
export function original(day: string, when: When) {
  if (when.is === 'whole_days') return day.slice(0, 10);
  if (day.includes('T')) return utc(day);
  const { start } = clocks(when);
  return instant(day + start.dateTime.slice(10), start.timeZone);
}
