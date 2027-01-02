/** What the calendar gives to the rest of the home, beside `server/shared/calendar.ts`. */
import type { Instant, OriginalStart, When } from '../shared/calendar.ts';
import type { By } from '../things/index.ts';

export interface EventDay {
  readonly event_id: string;
  /** Null for an event that does not repeat. On a series it asks for the next day, or the last. */
  readonly day: OriginalStart | null;
}
export interface DateOfEvent {
  /** Null if the event is gone. */
  readonly when: When | null;
  /** The date holds until this time. Null if it is over, and then it stays. */
  readonly holds_until: Instant | null;
}
export interface KnownGuest {
  readonly contact_address: string;
  readonly name: string | null;
  /** The start of the last event with them that is over. Null if all are still to come. */
  readonly last_event_at: Instant | null;
}
/** Why somebody asks the service at once. */
export interface LookCause {
  /** Who made the changes that this look finds. Null: nobody here. */
  readonly by: By | null;
  /** The outside ids that the change was about, if the caller knows them. Empty: each new thing. */
  readonly outside_event_ids?: readonly string[];
}
export type SetUpAnswer =
  | { readonly is: 'done' }
  /** In words for a person. */
  | { readonly is: 'refused'; readonly why: string };
/** An `.ics` file of one event, or of a series with all its days. */
export interface EventFile {
  readonly name: string;
  readonly text: string;
}
