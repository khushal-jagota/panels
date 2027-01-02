import { address_of, read_address } from "../../../../server/shared/thing_address.ts";
import { nameOf, numberOf } from "./days";
import type { View } from "./grid/events";
import type { CalendarPlace } from "./place";

/** The page that opens the calendar in the view that was used last, at today. */
export const CALENDAR_HREF = "#/calendar";
const VIEW_ADDRESS = /^#\/calendar\/(day|week|month|agenda)(?:\/(\d{4}-\d{2}-\d{2}))?$/;

export const isCalendarAddress = (hash: string): boolean => hash === CALENDAR_HREF || VIEW_ADDRESS.test(hash) || read_address(hash)?.kind === "event";
/** An event has its own address, in any view. Else the view and the day stand in it. */
export const calendarAddress = ({ view, day, event }: CalendarPlace): string => event ? address_of({ kind: "event", id: event.event_id }, event.day)
  : `${CALENDAR_HREF}/${view}${day === null ? "" : `/${nameOf(day)}`}`;
/** Without a view, the one that was used last counts. */
export function readCalendarAddress(hash: string): Omit<CalendarPlace, "view"> & { view: View | null } {
  const thing = read_address(hash);
  if (thing?.kind === "event") return { view: null, day: null, event: { event_id: thing.id, day: thing.part } };
  const found = VIEW_ADDRESS.exec(hash), day = found?.[2] === undefined ? NaN : numberOf(found[2]);
  return { view: (found?.[1] as View | undefined) ?? null, day: Number.isNaN(day) ? null : day, event: null };
}
