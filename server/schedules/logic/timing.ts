import { PlannerError } from '../../core/contracts.ts';
import { weekdays, type Timing } from '../contracts.ts';
import { parse_local_time } from '../../measure_sources/logic/local_time.ts';

const day = 86400;
function invalid(message: string): never {
  throw new PlannerError('validation', message);
}
function calendar(zone: string) {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    return invalid('Use a time zone such as Europe/London.');
  }
}
export function timing(input: Record<string, unknown>, prior?: Timing): Timing {
  const zone = 'zone' in input ? input.zone : prior?.zone;
  if (typeof zone !== 'string' || !zone || /^[+-]/.test(zone))
    invalid('Specify a named time zone.');
  calendar(zone);
  const times = 'times' in input ? input.times : prior?.times;
  if (
    !Array.isArray(times) ||
    !times.length ||
    times.some((t) => typeof t !== 'string' || 'error' in parse_local_time(t))
  )
    invalid('Specify one or more times in 24-hour HH:MM format.');
  const unique = [...new Set<string>(times)].sort();
  const choices = ['once', 'daily', 'weekly'].filter((k) => k in input);
  if (choices.length > 1) invalid('Choose only one of once, daily or weekly.');
  let repeat = prior?.repeat;
  if ('once' in input) {
    const date = input.once;
    if (
      typeof date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      invalid('Use a calendar date in YYYY-MM-DD format.');
    repeat = { once: date };
  } else if ('daily' in input) {
    if (input.daily !== true) invalid('daily must be true.');
    repeat = { daily: true };
  } else if ('weekly' in input) {
    const days = input.weekly;
    if (!Array.isArray(days) || !days.length || days.some((d) => !weekdays.includes(d)))
      invalid('Choose one or more weekdays.');
    repeat = { weekly: [...new Set(days)] };
  }
  if (!repeat) invalid('Choose once, daily or weekly.');
  if ('once' in repeat && unique.length !== 1) invalid('A one-time schedule needs one time.');
  return { zone, times: unique, repeat };
}

// Use UTC calendar arithmetic on local dates. Across a fold take the first instant.
// Across a gap advance by the size of the gap (02:30 becomes 03:30 in Berlin).
export function occurrences(t: Timing, now: number) {
  const fmt = calendar(t.zone);
  function local(seconds: number) {
    const parts = Object.fromEntries(
      fmt.formatToParts(seconds * 1000).map((p) => [p.type, Number(p.value)]),
    );
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) / 1000;
  }
  const today = Math.floor(local(now) / day) * day;
  let latest: number | null = null,
    next: number | null = null;
  for (let n = -8; n <= 8; n++) {
    const date = 'once' in t.repeat ? Date.parse(t.repeat.once) / 1000 : today + n * day;
    if (
      'weekly' in t.repeat &&
      !t.repeat.weekly.includes(weekdays[new Date(date * 1000).getUTCDay()]!)
    )
      continue;
    const before = local(date - day) - (date - day);
    const after = local(date + 2 * day) - (date + 2 * day);
    for (const time of t.times) {
      const wall = date + Number(time.slice(0, 2)) * 3600 + Number(time.slice(3)) * 60;
      const first = wall - before;
      const at =
        before === after || local(first) === wall || local(wall - after) !== wall
          ? first
          : wall - after;
      if (at <= now) latest = Math.max(latest ?? at, at);
      else next = Math.min(next ?? at, at);
    }
    if ('once' in t.repeat) break;
  }
  return { latest, next };
}
