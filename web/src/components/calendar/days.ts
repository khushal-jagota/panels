/** Days and clock times as the grid and the card speak of them: whole numbers, with no time zone.
 *  A day is its number since 1 January 1970, and a clock time is its minute since then. */
import type { Day } from "../../../../server/shared/calendar.ts";

export const DAY = 1440;
const DAY_MS = 86_400_000;
export const dayOf = (t: number): number => Math.floor(t / DAY);
export const numberOf = (day: Day): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
export const nameOf = (day: number): Day => new Date(day * DAY_MS).toISOString().slice(0, 10);
export const parts = (day: number): { y: number; m: number; d: number; w: number } => {
  const one = new Date(day * DAY_MS);
  return { y: one.getUTCFullYear(), m: one.getUTCMonth(), d: one.getUTCDate(), w: one.getUTCDay() };
};
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const short = (name: string): string => name.slice(0, 3);
export const isWeekend = (day: number): boolean => parts(day).w % 6 === 0;
/** `first` is the weekday on which a week starts: 0 is Sunday. */
export const weekStart = (day: number, first: number): number => day - ((parts(day).w - first + 7) % 7);
export const monthStart = (day: number): number => day - parts(day).d + 1;
export const daysInMonth = (day: number): number => { const { y, m } = parts(day); return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); };
export const addMonths = (day: number, by: number): number => {
  const { y, m, d } = parts(day), first = Date.UTC(y, m + by, 1) / DAY_MS;
  return first + Math.min(d, daysInMonth(first)) - 1;
};

export function clock(t: number, h24: boolean): string {
  const m = ((t % DAY) + DAY) % DAY, h = Math.floor(m / 60), mm = String(m % 60).padStart(2, "0");
  if (h24) return `${String(h).padStart(2, "0")}:${mm}`;
  return `${h % 12 || 12}${m % 60 ? `:${mm}` : ""} ${h < 12 ? "AM" : "PM"}`;
}
export function span(a: number, b: number, h24: boolean): string {
  const from = clock(a, h24), to = clock(b, h24);
  return !h24 && from.slice(-2) === to.slice(-2) ? `${from.slice(0, -3)} – ${to}` : `${from} – ${to}`;
}
export function length(minutes: number): string {
  if (minutes >= DAY && minutes % DAY === 0) return minutes === DAY ? "1 day" : `${minutes / DAY} days`;
  const h = Math.floor(minutes / 60), m = Math.round(minutes % 60);
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}
export const dayName = (day: number): string => { const { m, d, w } = parts(day); return `${short(WEEKDAYS[w]!)} ${d} ${short(MONTHS[m]!)}`; };
export const dayLong = (day: number): string => { const { m, d, w } = parts(day); return `${WEEKDAYS[w]} ${d} ${MONTHS[m]}`; };
export const dateWords = (day: number): string => { const { d, m } = parts(day); return `${d} ${short(MONTHS[m]!)}`; };
export const near = (day: number, today: number): string => day === today ? "Today" : day === today + 1 ? "Tomorrow" : day === today - 1 ? "Yesterday" : dayName(day);
