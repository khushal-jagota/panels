/** The one place that turns a day and a clock time into a real moment, and back. Only `Weeks` uses it. */
import type { Instant, TimeZone } from "../../../../server/shared/calendar.ts";

const MINUTE = 60_000, DAY_MINUTES = 1440;
const formats = new Map<TimeZone, Intl.DateTimeFormat>();
function formatOf(zone: TimeZone): Intl.DateTimeFormat {
  let format = formats.get(zone);
  if (!format) formats.set(zone, format = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }));
  return format;
}

/** What the clock of a zone shows, as a minute since 1 January 1970. */
export function clockAt(at: number, zone: TimeZone): number {
  const part: Record<string, number> = {};
  for (const { type, value } of formatOf(zone).formatToParts(at)) part[type] = Number(value);
  return Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!) / MINUTE;
}
const ahead = (at: number, zone: TimeZone): number => clockAt(at, zone) - Math.floor(at / MINUTE);

/** The moment at which the clock of a zone shows this minute. An hour that comes twice gives the first
 *  one. An hour that the clock skips gives the time after it, as iCalendar says: 01:30 becomes 02:30. */
export function momentAt(clock: number, zone: TimeZone): number {
  const before = ahead((clock - DAY_MINUTES) * MINUTE, zone), after = ahead((clock + DAY_MINUTES) * MINUTE, zone);
  const found = [before, after].map((by) => (clock - by) * MINUTE).filter((at) => clockAt(at, zone) === clock);
  return found.length ? Math.min(...found) : (clock - before) * MINUTE;
}
export const instantOf = (at: number): Instant => `${new Date(at).toISOString().slice(0, 19)}Z`;
