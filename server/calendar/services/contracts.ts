/**
 * The form of a service: Google, Outlook, and the schedules and deadlines of Regular Staff. Each
 * has one folder here, and only that folder knows how its service speaks. Each id in this file is
 * an outside id, so one that the service gave.
 */
import type { ActionRequest, ActionResult } from '../../connections/contracts.ts';
import type {
  Answer,
  BusyTimes,
  CalendarAccess,
  CalendarFields,
  Cannot,
  Colour,
  Contact,
  DayRange,
  FieldsInService,
  Instant,
  OriginalStart,
  ServiceName,
  SharedWith,
  TimeRange,
  When,
} from '../../shared/calendar.ts';

// ---- The way to speak -----------------------------------------------------------------------

/**
 * The way to one account. Who calls a service hands it in, so a service never knows who asks, and
 * never opens a login. Who hands it in also deals with a permission card. A service therefore never
 * hears "waiting".
 *
 * For a change, it also carries who allowed it. The waiting row makes one `Speak` for each entry,
 * for `send` and for `find`, and Connections lets only the tools of that entry through. A service
 * hands this on because it asks in no other way. So never keep a `Speak` for a later call.
 */
export interface Speak {
  /** The mail address of the account, to find the own line among the guests. */
  readonly own_address: string | null;
  request(request: Pick<ActionRequest, 'tool' | 'input'>): Promise<ActionResult>;
}

// ---- Refusals -------------------------------------------------------------------------------

/** Nothing went out after one of these two, so the same request can go again. */
export type NotNow =
  | { readonly is: 'signed_out' }
  /** Also when there is no connection, or after a read that failed for an unknown reason. */
  | { readonly is: 'try_later'; readonly after_seconds: number | null };
/** A real no. The same request gets the same answer. */
export interface Refused {
  readonly is: 'refused';
  /** In words for a person. */
  readonly why: string;
}
/** It perhaps went out. Nobody sends it again before `find` gave a yes or a no. */
export interface CannotTell {
  readonly is: 'cannot_tell';
}

// ---- What a service gives -------------------------------------------------------------------

/** What an event is called there. */
export interface OutsideEvent {
  readonly calendar_id: string;
  /** In a series, the id of the series. For a day that came without its series, its own id. */
  readonly event_id: string;
  /** One day of the series. */
  readonly day: OriginalStart | null;
}
/** An event as it stands at the service. */
export interface ServiceEvent extends FieldsInService {
  readonly outside: OutsideEvent;
  /** Set if this is one day of a series that this account cannot see. `outside.day` is null then. */
  readonly day_alone: OriginalStart | null;
  /** The same for this meeting in each account and in both services. In a series, for all days. */
  readonly shared_uid: string | null;
  readonly organizer: Contact | null;
  readonly guest_list_complete: boolean;
  readonly cancelled: boolean;
  /** Its own color there, only to show. No step changes it. */
  readonly colour_in_service: Colour | null;
  readonly details_hidden: boolean;
  readonly made_at: Instant | null;
  readonly changed_at: Instant | null;
  /** The version mark. An equal one means that nothing changed. */
  readonly version: string;
  /** The whole answer of the service for this event. It stays on the server. */
  readonly raw: unknown;
}
export type Found =
  /** An event, a series, or a day of a series that somebody changed. */
  | { readonly is: 'event'; readonly event: ServiceEvent }
  /**
   * A series with all of its changed and deleted days. A day that is not here follows the rule
   * again. A service that tells of each day by itself uses the two others.
   */
  | {
      readonly is: 'series_with_days';
      readonly event: ServiceEvent;
      readonly changed: readonly ServiceEvent[];
      readonly deleted: readonly OriginalStart[];
    }
  /** With a day, only this day of the series is deleted. */
  | { readonly is: 'deleted'; readonly outside: OutsideEvent }
  /** It is there, but it cannot be read. The home leaves it out and counts it. */
  | { readonly is: 'unreadable'; readonly outside: OutsideEvent; readonly why: string };

// ---- 1 and 2. Calendars ---------------------------------------------------------------------

export interface ServiceCalendar extends CalendarFields {
  readonly outside_id: string;
}
export type CalendarsAnswer =
  { readonly is: 'done'; readonly calendars: readonly ServiceCalendar[] } | NotNow;
export type CalendarChange =
  /**
   * The same key identifies a retry. With `repeat_calendar_creation` in `cannot`, the service
   * cannot store the key. After an uncertain creation, check the list before offering another try.
   */
  | { readonly is: 'make'; readonly name: string; readonly key: string }
  /** The address of a calendar, or the mail address of a person. */
  | { readonly is: 'follow'; readonly address: string }
  | { readonly is: 'rename'; readonly calendar_id: string; readonly name: string }
  /** The access `nothing` takes it back. */
  | ({ readonly is: 'share'; readonly calendar_id: string } & SharedWith)
  | { readonly is: 'delete' | 'stop_following'; readonly calendar_id: string };
export type CalendarChanged =
  /** Null after `delete` and `stop_following`. */
  | { readonly is: 'done'; readonly calendar: ServiceCalendar | null }
  | NotNow
  | Refused
  | CannotTell;

// ---- 3. What is new -------------------------------------------------------------------------

export interface ChangesQuestion {
  readonly calendar_id: string;
  /** From `calendars`. With `busy_times`, a service can have to ask in another way. */
  readonly access: CalendarAccess;
  readonly what:
    /** What is new since this mark. */
    | { readonly is: 'since'; readonly mark: string }
    | { readonly is: 'everything' }
    /** Only these dates, such as the nearest ones first. It never gives a mark. */
    | { readonly is: 'dates'; readonly dates: DayRange }
    /** The next part of an answer that had more. */
    | { readonly is: 'next_part'; readonly next: string };
}
export type ChangesAnswer =
  | { readonly is: 'part'; readonly found: readonly Found[]; readonly next: string }
  /** The last part. Only now is the answer complete. */
  | {
      readonly is: 'complete';
      readonly found: readonly Found[];
      /** Null if the question named dates. */
      readonly mark: Mark | null;
    }
  /** Ask for everything again. Not an error. */
  | { readonly is: 'mark_too_old' }
  | NotNow
  | Refused;
export interface Mark {
  readonly mark: string;
  /**
   * The dates that it looks at. An event outside of them is not deleted only because it did not
   * come. Null: all dates.
   */
  readonly dates: DayRange | null;
}

// ---- 4. One step of a change ----------------------------------------------------------------

/**
 * One request that changes something. An act with more of them, such as "this and following", is a
 * list in a fixed order. `key` names the step, and is the same each time that it is tried. A
 * service makes its own ids from it, so that a repeat makes nothing twice.
 */
export type Step = { readonly key: string } & (
  | {
      readonly is: 'make';
      readonly calendar_id: string;
      readonly fields: FieldsInService;
    }
  /** As `make`, for an event from a file. It is a private copy, and no guest hears of it. */
  | {
      readonly is: 'import';
      readonly calendar_id: string;
      readonly fields: FieldsInService;
      readonly shared_uid: string;
    }
  | {
      readonly is: 'change';
      readonly outside: OutsideEvent;
      /** Only fields that change, and never the own answer. */
      readonly before: Partial<FieldsInService>;
      /** The same fields. The guests need both, because only the difference goes out. */
      readonly after: Partial<FieldsInService>;
      /** What the home last saw. Null sends the change without a check. */
      readonly version: string | null;
    }
  /** Inside one account. */
  | { readonly is: 'move'; readonly outside: OutsideEvent; readonly to_calendar_id: string }
  | {
      readonly is: 'delete';
      readonly outside: OutsideEvent;
      readonly version: string | null;
    }
  | {
      readonly is: 'answer';
      readonly outside: OutsideEvent;
      readonly answer: Exclude<Answer, 'waiting'>;
      /** The words to the organizer, such as those of an out of office. */
      readonly message: string | null;
    }
);
export type Sent =
  | {
      readonly is: 'done';
      /**
       * As it stands there now, with a new id if it got one. Null if the change is in and only the
       * reading after it failed: never send it again, and read it later.
       */
      readonly now: Found | null;
    }
  | NotNow
  /** Somebody changed it since `version`. Nothing was written. */
  | { readonly is: 'changed_since'; readonly now: Found | null }
  | Refused
  | CannotTell;

// ---- 5. Is it there? ------------------------------------------------------------------------

export type FindQuestion =
  /** The `key` of a `make` or an `import`. For an event of which nobody heard an id yet. */
  OutsideEvent | { readonly calendar_id: string; readonly made_with: string };
export type FindAnswer =
  | { readonly is: 'yes'; readonly now: Found }
  /** It was never there, or it is deleted. */
  | { readonly is: 'no' }
  | CannotTell
  | NotNow;

// ---- 6 and 7. Busy times, and the days of a series ------------------------------------------

export interface BusyQuestion {
  readonly contact_addresses: readonly string[];
  readonly range: TimeRange;
}
export type BusyAnswer =
  /** One for each address of the question. */
  { readonly is: 'done'; readonly people: ReadonlyMap<string, BusyTimes> } | NotNow;

export interface TheirDaysQuestion {
  readonly calendar_id: string;
  readonly event_id: string;
  readonly dates: DayRange;
}
export type TheirDaysAnswer =
  | {
      readonly is: 'done';
      /** Where each day stands now, by its original start. */
      readonly days: ReadonlyMap<OriginalStart, When>;
    }
  /** The series is not there any more. */
  | { readonly is: 'gone' }
  | NotNow;

// ---- The service ----------------------------------------------------------------------------

/** The same seven functions for each service, and what it says without them. None stores anything. */
export interface CalendarService {
  readonly name: ServiceName;
  /** A limit of one calendar or of one person stands at the calendar or the event, and not here. */
  readonly cannot: readonly Cannot[];
  /**
   * Each tool that this change can use at the service, also to read, and also those of `find`. A
   * change asks for these before it waits, and a tool that is missing here is refused when it goes
   * out. So a change uses only tools that have a name, and never `tool: null`. This function asks
   * the service nothing.
   */
  tools_for(
    change: { readonly step: Step } | { readonly calendar: CalendarChange },
  ): readonly string[];
  /** The calendars of an account, and what it can do with each. */
  calendars(speak: Speak): Promise<CalendarsAnswer>;
  set_calendar(speak: Speak, change: CalendarChange): Promise<CalendarChanged>;
  changed_since(speak: Speak, question: ChangesQuestion): Promise<ChangesAnswer>;
  send(speak: Speak, step: Step): Promise<Sent>;
  find(speak: Speak, question: FindQuestion): Promise<FindAnswer>;
  busy(speak: Speak, question: BusyQuestion): Promise<BusyAnswer>;
  /** The days as the service works them out. The home compares its own with them each night. */
  their_days(speak: Speak, question: TheirDaysQuestion): Promise<TheirDaysAnswer>;
}
