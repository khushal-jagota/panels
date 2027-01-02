/** What `Weeks` asks of the home. The sample and the home answer the same questions. */
import type { ChangedFields, DaysAnswer, DaysQuestion, EventAnswer, EventData, EventQuestion, OriginalStart, SetupAnswer } from "../../../../server/shared/calendar.ts";

export interface EventChange {
  readonly event_id: string;
  readonly day: OriginalStart | null;
  /** What stood there when the person changed it. */
  readonly saw: ChangedFields;
  readonly wants: EventData;
}
export type ChangeAnswer =
  | { readonly is: "saved" }
  | { readonly is: "refused"; readonly why: string };

export interface CalendarHome {
  setup(): Promise<SetupAnswer>;
  days(question: DaysQuestion): Promise<DaysAnswer>;
  event(question: EventQuestion): Promise<EventAnswer>;
  /** Without a connection it throws. */
  change(change: EventChange): Promise<ChangeAnswer>;
  /** Calls `heard` when something is new, until the answer is called. */
  onNews(heard: () => void): () => void;
  /** The first opening of the page is the yes for the accounts that are connected already. */
  opened(): void;
}

/** The home keeps no events yet, so the calendar is empty. */
const EMPTY: CalendarHome = {
  setup: async () => ({ accounts: [], calendars: [], choices: { new_event_calendar_id: null, new_event_has_call: false, reminders_on: true, shows_weekends: true, working_hours: { weekdays: [1, 2, 3, 4, 5], from: "09:00", until: "18:00" } } }),
  days: async () => ({ events: [], not_read: [], more: false }),
  event: async () => ({ is: "gone" }),
  change: async () => ({ is: "refused", why: "No calendar is connected" }),
  onNews: () => () => {},
  opened: () => {},
};
let home = EMPTY;
export const calendarHome = (): CalendarHome => home;
/** Before the app starts. */
export const useCalendarHome = (other: CalendarHome): void => { home = other; };
