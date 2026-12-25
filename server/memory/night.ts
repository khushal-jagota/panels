const NIGHT_BEGINS_HOUR = 1;
const NIGHT_ENDS_HOUR = 5;

export interface LocalTime {
  readonly date: string;
  readonly hour: number;
}
export function local_time(now: Date, time_zone: string): LocalTime {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: time_zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}
export function is_time_zone(name: string): boolean {
  try {
    return Boolean(new Intl.DateTimeFormat('en-US', { timeZone: name }));
  } catch {
    return false;
  }
}
export function days_after(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}
/** After the memory is turned on, the first night is the one that comes. */
export function first_night({ date, hour }: LocalTime): string {
  return hour < NIGHT_BEGINS_HOUR ? date : days_after(date, 1);
}
/**
 * A quiet moment in the night starts it. The end of the night starts it anyway, and a home that
 * was off or asleep starts it when it is back.
 */
export function night_is_due(next_night: string, now: LocalTime, quiet: boolean): boolean {
  if (now.date !== next_night) return now.date > next_night;
  return now.hour >= NIGHT_ENDS_HOUR || (now.hour >= NIGHT_BEGINS_HOUR && quiet);
}
/** The first second of a day of the person, and of the day after it. */
export function day_bounds(date: string, time_zone: string): { from: number; until: number } {
  const first_second = (day: string) => {
    const midnight = Date.parse(`${day}T00:00:00Z`);
    // The difference to UTC at that moment, which the second pass corrects after a clock change.
    let at = midnight;
    for (let pass = 0; pass < 2; pass++) {
      const shown = new Date(at).toLocaleString('sv-SE', { timeZone: time_zone });
      at = midnight - (Date.parse(`${shown.replace(' ', 'T')}Z`) - at);
    }
    return at / 1000;
  };
  return { from: first_second(date), until: first_second(days_after(date, 1)) };
}
