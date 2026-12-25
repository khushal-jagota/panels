/**
 * How often the memory looks: the times of GBrain 0.60.886.0 for each kind of source. Quo has none
 * there, so it has the time of Slack, because both are messages.
 */
import type { MemoryService } from '../contracts.ts';

const MINUTE = 60;
const EVERY: Readonly<Record<Exclude<MemoryService, 'circleback'> | 'link', number>> = {
  gmail: 5 * MINUTE,
  googlecalendar: 5 * MINUTE,
  googlecontacts: 5 * MINUTE,
  github: 5 * MINUTE,
  slack: 30 * MINUTE,
  slackbot: 30 * MINUTE,
  twitter: 30 * MINUTE,
  quo: 30 * MINUTE,
  fireflies: 60 * MINUTE,
  link: 6 * 60 * MINUTE,
};
/** Circleback: three times on a weekday, at the hours of the person. */
const HOURS = [10, 16, 21];

export function is_due(
  kind: MemoryService | 'link',
  last: number | undefined,
  now: number,
  time_zone: string,
): boolean {
  if (last === undefined) return true;
  if (kind !== 'circleback') return now - last >= EVERY[kind];
  const parts = new Intl.DateTimeFormat('en-US', {
    ...{ timeZone: time_zone, weekday: 'short', hour: '2-digit', hourCycle: 'h23' },
  }).formatToParts(now * 1000);
  const part = (type: string) => parts.find((found) => found.type === type)!.value;
  return (
    !part('weekday').startsWith('S') &&
    HOURS.includes(Number(part('hour'))) &&
    now - last >= 60 * MINUTE
  );
}
