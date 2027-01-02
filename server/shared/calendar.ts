/**
 * The form of an event, for the home, its services and the screens. No word of Google or Outlook
 * stands here. `docs/calendar.md` explains it.
 */
import type { Person } from './identity.ts';

// ---- Times ----------------------------------------------------------------------------------

/** Such as `2027-01-12`. */
export type Day = string;
/** In UTC, always in the one form `2027-01-12T10:42:00Z`, so that two can be compared as text. */
export type Instant = string;
/** An IANA name, such as `Europe/London`. */
export type TimeZone = string;
/**
 * Names one day of a series: where the rule first put it. It stays the same when the day moves. It
 * is a `Day` in a series of whole days, and else an `Instant`.
 */
export type OriginalStart = string;

export interface Moment {
  readonly at: Instant;
  /** The zone in which somebody set this time. Null if the service does not name one that we know. */
  readonly time_zone: TimeZone | null;
}
export type When =
  /** `until` is the day after the last one, so it is always later than `first`. */
  | { readonly is: 'whole_days'; readonly first: Day; readonly until: Day }
  /** A flight can end in another zone. A series repeats in the zone of its start. */
  | { readonly is: 'times'; readonly start: Moment; readonly end: Moment };
/** `until` is not part of it. */
export interface DayRange {
  readonly from: Day;
  readonly until: Day;
}
export interface TimeRange {
  readonly from: Instant;
  readonly until: Instant;
}

// ---- People and answers ---------------------------------------------------------------------

export interface Contact {
  /** A mail address. Null if the service does not show it. */
  readonly contact_address: string | null;
  readonly name: string | null;
  /** The account that holds this copy. */
  readonly me: boolean;
}
export type Answer = 'yes' | 'maybe' | 'no' | 'waiting';
export interface Guest extends Contact {
  readonly answer: Answer;
  readonly optional: boolean;
  /** A room is no person, so it does not count in "everybody else declined". */
  readonly room: boolean;
}
/** What guests can do beside their own answer. Each one is filled in, also when it is the usual. */
export interface GuestsCan {
  readonly change: boolean;
  readonly invite: boolean;
  readonly see_guests: boolean;
}

// ---- The parts of an event ------------------------------------------------------------------

/** A color of the app, such as `colour-6`, or an own one, such as `#3366cc`. */
export type Colour = string;
export type Call = CallPhones &
  (
    | {
        /** Made by the service of the calendar, so a person can take it off. */
        readonly is: 'of_service';
        /** Null asks for a new one. It is also null while the service still makes it. */
        readonly link: string | null;
      }
    | {
        /**
         * Each other link, such as Zoom. The home finds it in the place and then in the notes, and
         * also writes it there, because a service has no field that we can write it to.
         */
        readonly is: 'other';
        readonly link: string;
      }
  );
export interface CallPhones {
  /**
   * The numbers that the service keeps at the call. Only the service sets them, so a change leaves
   * them out. Numbers in the place or in the notes stay there.
   */
  readonly phones?: readonly CallPhone[];
}
export interface CallPhone {
  /** As the service writes it, such as `+44 20 7946 0123`. */
  readonly number: string;
  /** What a person types after the call starts. */
  readonly code: string | null;
}
export interface Reminder {
  readonly minutes_before: number;
  /** The service sends a mail for this one. Regular Staff does not. */
  readonly by_mail: boolean;
}
export type Reminders =
  /** Those of the calendar. */
  | { readonly are: 'usual' }
  /** At most `MOST_REMINDERS`. Empty means none. */
  | { readonly are: 'own'; readonly reminders: readonly Reminder[] };
export const MOST_REMINDERS = 5;

/** A kind that a service adds later arrives as `normal`. */
export type EventKind =
  | { readonly is: 'normal' | 'focus_time' | 'birthday' | 'from_mail' }
  | OutOfOffice
  | { readonly is: 'working_location'; readonly place: 'home' | 'office' | 'other' }
  /** From Regular Staff itself. `agent` is the one that runs, or the Manager of the Ticket. */
  | { readonly is: 'agent_run' | 'deadline'; readonly agent: AgentOnCalendar };
export interface OutOfOffice {
  readonly is: 'out_of_office';
  /** `new` declines only an invitation that was made after `since`. */
  readonly declines: 'none' | 'new' | 'all';
  readonly message: string;
  /** When the person made this choice. Null if nobody made it here or the service does not say. */
  readonly since: Instant | null;
}
export interface AgentOnCalendar {
  readonly kind: 'chief' | 'manager' | 'ticket';
  readonly id: string;
  readonly name: string;
  /** What a press opens. Null for a schedule, which has no page of its own. */
  readonly ticket_id: string | null;
}

/**
 * The repeat rule in the lines of iCalendar (RFC 5545): RRULE, RDATE, EXRULE and EXDATE, as the
 * service wrote them. A line that the editor cannot show stays as it is.
 */
export type RuleLines = readonly string[];
/** What the editor can show and make. */
export interface EditableRule {
  readonly every: 'day' | 'weekday' | 'week' | 'month' | 'year';
  /** 2 is every second one. */
  readonly step: number;
  /** For `week`: 0 is Sunday. */
  readonly weekdays: readonly number[];
  /** For `month`: the second Tuesday is 2, and the last one is -1. Null repeats the date. */
  readonly nth: number | null;
  readonly ends:
    | { readonly is: 'never' }
    /** This day is still part of it. */
    | { readonly is: 'on'; readonly last: Day }
    | { readonly is: 'after'; readonly times: number };
}

/** The same for all guests. A change of one reaches them. */
export interface MeetingFields {
  readonly title: string;
  /** One part: start, end and zone change and go back together. */
  readonly when: When;
  /**
   * Empty for an event that does not repeat. On a day of a series it is the rule of the series,
   * but a service leaves it empty there.
   */
  readonly rule: RuleLines;
  /** Free text. */
  readonly place: string;
  /** Markdown, with bold, lists and links. */
  readonly notes: string;
  readonly call: Call | null;
  /** Holds the organizer only if they take part, and then with a yes. */
  readonly guests: readonly Guest[];
  readonly guests_can: GuestsCan;
  readonly kind: EventKind;
}
/** Only of this copy. A change of one reaches nobody. */
export interface OwnFields {
  readonly reminders: Reminders;
  /** False leaves the time free. */
  readonly busy: boolean;
  readonly visibility: 'default' | 'public' | 'private';
}
/** The fields that a service holds and that a change can change. */
export interface FieldsInService extends MeetingFields, OwnFields {
  /** Null if nobody asked this account. */
  readonly my_answer: Answer | null;
}
/** What a change can change. The undo compares field by field. */
export interface EventFields extends FieldsInService {
  /** A new one moves the event. Into another account it is a new event and the end of the old one. */
  readonly calendar_id: string;
  /**
   * The color that this person gave the event. It wins over `colour_in_service`. It stays in
   * Regular Staff, so no service hears of it. Null takes it off.
   */
  readonly colour_here: Colour | null;
}
/** A field that is left out stays as it is. */
export type ChangedFields = Partial<EventFields>;
/** Which days a change of a series means. */
export type SeriesDays = 'only_this' | 'this_and_following' | 'whole_series';
/**
 * What `saw`, `wants`, `before` and `after` of a shared change hold for an event, so the change is a
 * `Change<EventData>` of `server/things/`. The `part` of its `about` names the day of a series.
 */
export interface EventData {
  /**
   * Null if the change names no day. Also null if the author did not say, and then the writer asks
   * with `choose`. It stands here and not only in the words, because an undo has no words.
   */
  readonly days: SeriesDays | null;
  readonly fields: ChangedFields;
}
/** The words of a shared change that a choice gives back: which copy, and which days. */
export type EventWords = { readonly account_id: string } | { readonly days: SeriesDays };

// ---- What a screen reads of an event --------------------------------------------------------

/** Worked out at each read, because it depends on who looks. */
export type Allowed =
  | { readonly is: 'allowed' }
  /** In words, such as "Only Mara Lind can add guests". */
  | { readonly is: 'not_allowed'; readonly why: string };
export interface EventRights {
  /** Title, time, rule, place, notes, call and kind. */
  readonly change_details: Allowed;
  /** Reminders, busy and visibility. `colour_here` needs no right, because it stays here. */
  readonly change_own_fields: Allowed;
  readonly invite: Allowed;
  readonly remove_guests: Allowed;
  readonly set_what_guests_can: Allowed;
  readonly answer: Allowed;
  readonly move_to_calendar: Allowed;
  /**
   * As organizer, this cancels the event for all. As a guest, it takes only my copy away,
   * and Outlook does not have that.
   */
  readonly delete: Allowed;
  readonly act_as_organizer: Allowed;
}
/** If the last change reached the service. */
export type SavedState =
  | { readonly is: 'saved' }
  | { readonly is: 'on_its_way' }
  /**
   * The fields show again what the service has. A new event that was refused has nothing there, so
   * it stays with its own fields.
   */
  | { readonly is: 'refused'; readonly why: string }
  | { readonly is: 'not_known_if_it_went_out' };
/** One line for each time that an event happens. */
export interface EventOnDay {
  /** The id of Regular Staff. All days of a series have the same one. */
  readonly event_id: string;
  /** Null for an event that is no day of a series. */
  readonly day: OriginalStart | null;
  /** `day_alone`: somebody was invited to this day only, so there is no series to change. */
  readonly repeats: 'no' | 'series' | 'day_alone';
  /** Changes go to this one. */
  readonly calendar_id: string;
  /** More calendars of the same account that hold the same event. It is one event. */
  readonly other_calendar_ids: readonly string[];
  readonly title: string;
  readonly when: When;
  /**
   * Where a screen puts it, in the zone of the question: `2027-01-12T11:00`, with no zone. Null for
   * whole days. On the day when the clock changes, only `when` gives the true length.
   */
  readonly on_screen: { readonly start: string; readonly end: string } | null;
  readonly kind: EventKind;
  readonly place: string;
  readonly call: Call | null;
  readonly busy: boolean;
  readonly my_answer: Answer | null;
  readonly has_other_guests: boolean;
  readonly all_others_declined: boolean;
  /** The organizer took it back, and the service still shows it. */
  readonly cancelled: boolean;
  /** The calendar shows only that somebody is busy. The title is empty then. */
  readonly details_hidden: boolean;
  /** Only to show. Null if the service gives it the color of its calendar. */
  readonly colour_in_service: Colour | null;
  /** As in `EventFields`. Without the two, the event has the color of its calendar. */
  readonly colour_here: Colour | null;
  /** So that a drag can say at once why it does not work. */
  readonly change_details: Allowed;
  readonly state: SavedState;
}
/** One event with all that the card and the editor show. */
export interface OpenEvent extends EventOnDay, EventFields {
  /** Null if it does not repeat, or if the editor cannot show the rule. */
  readonly editable_rule: EditableRule | null;
  readonly organizer: Contact | null;
  /** False if the organizer hides the list or the service cut it. */
  readonly guest_list_complete: boolean;
  /** The reminders that count, also when they are the usual ones. */
  readonly reminders_that_count: readonly Reminder[];
  readonly rights: EventRights;
  /** The same meeting in other accounts. Each copy has an id of its own. */
  readonly copies: readonly EventCopy[];
  /** What the person wanted when the service refused, for "Try again". */
  readonly refused_change: EventData | null;
  readonly made_at: Instant | null;
  readonly changed_at: Instant | null;
}
export interface EventCopy {
  readonly event_id: string;
  readonly day: OriginalStart | null;
  readonly account_id: string;
  readonly calendar_id: string;
  readonly organizes: boolean;
  readonly my_answer: Answer | null;
}

// ---- Accounts and calendars -----------------------------------------------------------------

export type ServiceName = 'google' | 'outlook' | 'regular_staff';
/** What a service cannot do. A screen hides it. */
export type Cannot =
  /** Guests can never do this there, and nobody can allow it. */
  | 'let_guests_change'
  | 'let_guests_invite'
  | 'hide_guest_list'
  | 'hold_more_than_one_reminder'
  | 'hold_usual_reminders'
  | 'take_off_call'
  | 'decline_while_away'
  | 'move_events'
  /** It takes only what an `EditableRule` can say. */
  | 'hold_any_rule'
  /**
   * If the time or the rule of a series changes, the service drops each changed and each deleted
   * day, and these days follow the rule again. A screen says so before the change.
   */
  | 'keep_changed_days'
  | 'make_calendars'
  /** After an uncertain creation, check the list before offering another try. */
  | 'repeat_calendar_creation'
  | 'rename_calendars'
  | 'share_calendars'
  | 'delete_calendars'
  | 'follow_calendars'
  | 'import_events';

export type AccountState =
  | { readonly is: 'ready' }
  /** Null before the first days are here. */
  | { readonly is: 'first_import'; readonly read: DayRange | null }
  | { readonly is: 'signed_out' }
  /** A person turned it off, or did not turn it on yet. Our copy is gone. */
  | { readonly is: 'off' }
  | { readonly is: 'not_reached'; readonly since: Instant };
/** One sign-in at a service. */
export interface Account {
  readonly id: string;
  /** Whose account it is. */
  readonly person: Person;
  readonly service: ServiceName;
  /** Such as the mail address. */
  readonly name: string;
  readonly state: AccountState;
  readonly cannot: readonly Cannot[];
  /** What this person chose for all its calendars. */
  readonly colour: Colour | null;
}

/** What the service lets this account see and do there. Each one can do all before it. */
export const CALENDAR_ACCESS = ['nothing', 'busy_times', 'see', 'change', 'own'] as const;
export type CalendarAccess = (typeof CALENDAR_ACCESS)[number];
export interface SharedWith {
  readonly contact_address: string;
  readonly access: CalendarAccess;
}
/** What the service says about a calendar. */
export interface CalendarFields {
  readonly name: string;
  readonly time_zone: TimeZone | null;
  /** The first one of the account. */
  readonly main: boolean;
  /** Birthdays and holidays change so seldom that the home reads them once a day. */
  readonly holds: 'events' | 'birthdays' | 'holidays';
  readonly access: CalendarAccess;
  /** The account does not own it and only follows it. */
  readonly followed: boolean;
  /** Whose calendar it is, when it is the one of another person. */
  readonly of_person: Contact | null;
  readonly colour_in_service: Colour | null;
  readonly usual_reminders: readonly Reminder[];
  /** The name of the calls that the service makes here, such as "Teams". Null if it makes none. */
  readonly makes_calls: string | null;
  /** Null if this account cannot see it. */
  readonly shared_with: readonly SharedWith[] | null;
}
export type CalendarState =
  | { readonly is: 'ready' }
  | { readonly is: 'not_synced'; readonly since: Instant; readonly why: string };
export interface Calendar extends CalendarFields {
  readonly id: string;
  /** The source of a calendar is its account. An event has no source of its own. */
  readonly account_id: string;
  readonly state: CalendarState;
  /** Events that the home could not read, and left out. */
  readonly events_left_out: number;
  readonly rights: {
    readonly rename: Allowed;
    readonly share: Allowed;
    readonly delete: Allowed;
  };
  /** The color that shows, after all choices of this person. */
  readonly colour: Colour;
  /** What "Reset to default" gives. */
  readonly usual_colour: Colour;
  readonly shown: boolean;
  readonly counts_as_my_time: boolean;
}

/** The choices of one person that belong to no single calendar. */
export interface CalendarChoices {
  /** Null takes the main calendar. */
  readonly new_event_calendar_id: string | null;
  /** The last choice, so that the next new event starts with it. */
  readonly new_event_has_call: boolean;
  readonly reminders_on: boolean;
  readonly shows_weekends: boolean;
  readonly working_hours: WorkingHours;
}
export interface WorkingHours {
  /** 0 is Sunday. */
  readonly weekdays: readonly number[];
  /** Such as `09:00`, in the zone of the person. */
  readonly from: string;
  readonly until: string;
}

// ---- What the screens ask, and the answers --------------------------------------------------

export interface DaysQuestion {
  /** Null looks at all dates. A series then stands once, with its day that is nearest to now. */
  readonly dates: DayRange | null;
  readonly time_zone: TimeZone;
  /** Null takes the calendars that this person shows. */
  readonly calendar_ids: readonly string[] | null;
  readonly guest?: string;
  /** Contact addresses, as `guest`. */
  readonly organizer?: string;
  readonly my_answer?: Answer;
  /** Words in the title, the place, the notes or the names of guests. */
  readonly words?: string;
  /**
   * Only what runs now or is still to come. A series without `dates` then stands with its next day,
   * or with the one that runs.
   */
  readonly not_over?: boolean;
  /** The nearest to now first, and with `not_over` the earliest start first. Without it, all. */
  readonly at_most?: number;
}
export interface DaysAnswer {
  /** By start, and whole days before times. */
  readonly events: readonly EventOnDay[];
  /** The parts of the question that the home has not read. Empty: this is all. */
  readonly not_read: readonly NotRead[];
  /** `at_most` left some out. */
  readonly more: boolean;
  /** The home has no search for words yet, so `words` did not count. */
  readonly words_did_not_count?: true;
}
export interface NotRead extends DayRange {
  readonly calendar_id: string;
}

export interface EventQuestion {
  readonly event_id: string;
  /** Null on a series takes its day that is nearest to now. */
  readonly day: OriginalStart | null;
  readonly time_zone: TimeZone;
}
export type EventAnswer =
  | { readonly is: 'there'; readonly event: OpenEvent }
  | { readonly is: 'gone' }
  /** The import did not reach it yet. */
  | { readonly is: 'not_read' };

export interface SetupAnswer {
  readonly accounts: readonly Account[];
  readonly calendars: readonly Calendar[];
  readonly choices: CalendarChoices;
}
/** What a person changes in the side panel. Null as a color goes back to the usual one. */
export type SetupChange =
  | { readonly is: 'account_on'; readonly account_id: string; readonly on: boolean }
  | { readonly is: 'account_colour'; readonly account_id: string; readonly colour: Colour | null }
  | { readonly is: 'calendar_colour'; readonly calendar_id: string; readonly colour: Colour | null }
  | { readonly is: 'shown'; readonly calendar_ids: readonly string[]; readonly shown: boolean }
  | { readonly is: 'counts_as_my_time'; readonly calendar_id: string; readonly counts: boolean }
  | { readonly is: 'choices'; readonly choices: Partial<CalendarChoices> }
  | { readonly is: 'make'; readonly account_id: string; readonly name: string }
  | { readonly is: 'follow'; readonly account_id: string; readonly address: string }
  | { readonly is: 'rename'; readonly calendar_id: string; readonly name: string }
  /** The text of an `.ics` file. Its events go into this calendar. */
  | { readonly is: 'import'; readonly calendar_id: string; readonly file: string }
  | ({ readonly is: 'share'; readonly calendar_id: string } & SharedWith)
  | { readonly is: 'delete' | 'stop_following'; readonly calendar_id: string };

export interface FreeTimesQuestion {
  /** All of them and the person who asks must be free. Empty asks only for the own free times. */
  readonly contact_addresses: readonly string[];
  readonly dates: DayRange;
  readonly time_zone: TimeZone;
  readonly minutes: number;
  /** Null takes the whole day. */
  readonly working_hours: WorkingHours | null;
  /** The event that looks for a new time does not block itself. */
  readonly without?: { readonly event_id: string; readonly day: OriginalStart | null };
}
export interface FreeTimesAnswer {
  /** Each is at least as long as the question asks, and can be longer. */
  readonly free: readonly TimeRange[];
  /** One for each address of the question. `free` does not count somebody who cannot be seen. */
  readonly people: readonly BusyPerson[];
}
export type BusyPerson = { readonly contact_address: string } & BusyTimes;
export type BusyTimes =
  | { readonly is: 'seen'; readonly busy: readonly TimeRange[] }
  | { readonly is: 'cannot_see' }
  /** The service did not answer now. */
  | { readonly is: 'not_read' };
