/** Days and times for the sample. The product works them out in another place. */
import type { Day, Instant, TimeZone } from '../../shared/calendar.ts';

const midnight = (day: Day): Date => new Date(`${day}T00:00:00Z`);
export const add_days = (day: Day, count: number): Day =>
  new Date(midnight(day).getTime() + count * 86_400_000).toISOString().slice(0, 10);
export const weekday_of = (day: Day): number => midnight(day).getUTCDay();
/** From the first day, and without the last one. */
export function days_between(from: Day, until: Day): Day[] {
  const days: Day[] = [];
  for (let day = from; day < until; day = add_days(day, 1)) days.push(day);
  return days;
}
const clocks = new Map<TimeZone, Intl.DateTimeFormat>();
/** What the clock shows there, such as `2027-01-12T11:00`. */
export function clock_in(at: Instant, zone: TimeZone): string {
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone,
      dateStyle: 'short',
      timeStyle: 'medium',
    });
    clocks.set(zone, clock);
  }
  const text = clock.format(new Date(at));
  return text.slice(0, 16).replace(' ', 'T');
}
export function instant_of(day: Day, time: string, zone: TimeZone): Instant {
  const wanted = Date.parse(`${day}T${time}:00Z`);
  // The second look counts when the clock changes between the two.
  let found = wanted;
  for (let look = 0; look < 2; look++)
    found += wanted - Date.parse(`${clock_in(new Date(found).toISOString(), zone)}:00Z`);
  return new Date(found).toISOString().replace('.000Z', 'Z');
}
