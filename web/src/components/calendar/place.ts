import type { View } from "./grid/events";
import type { EventName } from "./weeks.svelte";

/** Where a calendar opens, and where it stands. */
export interface CalendarPlace {
  readonly view: View;
  /** A day as a number (`days.ts`). Null is today. */
  readonly day: number | null;
  readonly event: EventName | null;
}
