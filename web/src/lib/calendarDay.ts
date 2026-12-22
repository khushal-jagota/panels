/** A calendar day, `2026-12-31`, in the browser's own date style. Midday UTC keeps it the same
 *  day in every time zone. Text that is not a day comes back unchanged. */
export function calendarDayText(
  day: string,
  options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }
): string {
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
}
