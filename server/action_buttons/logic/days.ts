/** The calendar day of a moment in a time zone, as YYYY-MM-DD. */
export const day_in = (zone: string, at: number): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at * 1000);

/** The next time of a day is always today or tomorrow. */
export const day_word = (zone: string, at: number, now: number): string =>
  day_in(zone, at) === day_in(zone, now) ? 'Today' : 'Tomorrow';
