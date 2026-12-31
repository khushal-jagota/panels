/** A format costs far more to make than to use, and a chart asks for one for each bar. */
const formats = new Map<string, Intl.DateTimeFormat>();

/** A calendar day, `2026-12-31`, in the browser's own date style. Midday UTC keeps it the same
 *  day in every time zone. Text that is not a day comes back unchanged. */
export function calendarDayText(day: string, options?: Intl.DateTimeFormatOptions): string {
  const date = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  const key = options ? JSON.stringify(options) : "";
  let format = formats.get(key);
  if (!format) formats.set(key, format = new Intl.DateTimeFormat(undefined, { ...options ?? { month: "short", day: "numeric" }, timeZone: "UTC" }));
  return format.format(date);
}
