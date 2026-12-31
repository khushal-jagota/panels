let shortDay: Intl.DateTimeFormat | undefined;

/** A calendar day, `2026-12-31`, in the browser's own date style. Midday UTC keeps it the same
 *  day in every time zone. Text that is not a day comes back unchanged. */
export function calendarDayText(day: string, options?: Intl.DateTimeFormatOptions): string {
  const date = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  if (options) return date.toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
  shortDay ??= new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  return shortDay.format(date);
}
