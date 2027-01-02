/**
 * One invented calendar for all tests and for the screens. `SampleHome` gives the answers that the
 * screens read. `sample_service.ts` gives the same events as a service says them, and stands apart
 * because the web app cannot load the types of Connections.
 */
import type {
  Account,
  AccountState,
  Allowed,
  BusyPerson,
  Calendar,
  CalendarChoices,
  CalendarState,
  Contact,
  DayRange,
  DaysAnswer,
  DaysQuestion,
  EditableRule,
  EventAnswer,
  EventCopy,
  EventOnDay,
  EventQuestion,
  EventRights,
  FreeTimesAnswer,
  FreeTimesQuestion,
  Instant,
  OpenEvent,
  OriginalStart,
  SavedState,
  SetupAnswer,
  TimeRange,
  When,
} from '../../shared/calendar.ts';
import type { Person } from '../../shared/identity.ts';
import { ACCOUNTS, CALENDARS, EVENTS, MADE_AT, NOW, SERIES_DATES } from './sample_events.ts';
import type { SampleCalendar, SampleEvent } from './sample_events.ts';
import { add_days, clock_in, days_between, instant_of, weekday_of } from './sample_time.ts';

export { NOW, SERIES_DATES, TIME_ZONE, TODAY } from './sample_events.ts';
export const PERSON: Person = { kind: 'person', id: 'sample-person' };

/** What is wrong in the sample now, by id. Nothing is wrong without it. */
export interface Wrong {
  readonly accounts?: Readonly<Record<string, AccountState>>;
  readonly calendars?: Readonly<Record<string, CalendarState>>;
  /** By the id of the event, for all of its days. */
  readonly events?: Readonly<Record<string, SavedState>>;
}
/** One of each, to draw and to test. */
export const ALL_WRONG: Wrong = {
  accounts: {
    home: { is: 'first_import', read: { from: '2027-01-05', until: '2027-01-20' } },
    harbour: { is: 'signed_out' },
  },
  calendars: {
    team: {
      is: 'not_synced',
      since: '2027-01-10T18:00:00Z',
      why: 'Google does not answer for this calendar.',
    },
  },
  events: {
    website: { is: 'on_its_way' },
    printer: { is: 'refused', why: 'Google did not take the change.' },
    quote: { is: 'not_known_if_it_went_out' },
  },
};

// ---- The days -------------------------------------------------------------------------------

export interface OneTime {
  readonly event: SampleEvent;
  readonly day: OriginalStart | null;
  readonly when: When;
}
export function times_of(event: SampleEvent): readonly OneTime[] {
  const { series, fields, day_alone } = event;
  if (!series) return [{ event, day: day_alone, when: fields.when }];
  return series.days
    .filter((day) => !series.deleted.has(day))
    .map((day) => ({
      event,
      day,
      when: series.changed.get(day)?.when ?? on_day(fields.when, day),
    }));
}
/** The same clock times as the first day has. */
function on_day(first: When, day: OriginalStart): When {
  if (first.is === 'whole_days') return first;
  const zone = first.start.time_zone!;
  const date = clock_in(day, zone).slice(0, 10);
  const end = instant_of(date, clock_in(first.end.at, zone).slice(11), zone);
  return { ...first, start: { at: day, time_zone: zone }, end: { at: end, time_zone: zone } };
}
function range_of(when: When, zone: string): TimeRange {
  return when.is === 'times'
    ? { from: when.start.at, until: when.end.at }
    : {
        from: instant_of(when.first, '00:00', zone),
        until: instant_of(when.until, '00:00', zone),
      };
}
/** Nearest to now first. */
function nearest(times: readonly OneTime[], zone: string): readonly OneTime[] {
  const far = ({ when }: OneTime): number =>
    Math.abs(Date.parse(range_of(when, zone).from) - Date.parse(NOW));
  return times.toSorted((a, b) => far(a) - far(b));
}
/** An event that starts now is not over, also if it has no length. */
const is_over = ({ when }: OneTime, zone: string): boolean => {
  const { from, until } = range_of(when, zone);
  return until <= NOW && from < NOW;
};
/** An event with no length counts at its start. */
const meets = (one: TimeRange, other: TimeRange): boolean =>
  one.from < other.until && (one.until > other.from || one.from === other.from);
const in_zone = ({ from, until }: DayRange, zone: string): TimeRange => ({
  from: instant_of(from, '00:00', zone),
  until: instant_of(until, '00:00', zone),
});

// ---- What a person can do -------------------------------------------------------------------

const YES: Allowed = { is: 'allowed' };
const no = (why: string): Allowed => ({ is: 'not_allowed', why });
function rights_of(event: SampleEvent, calendar: SampleCalendar): EventRights {
  const all = (allowed: Allowed): EventRights => ({
    change_details: allowed,
    change_own_fields: allowed,
    invite: allowed,
    remove_guests: allowed,
    set_what_guests_can: allowed,
    answer: allowed,
    move_to_calendar: allowed,
    delete: allowed,
    act_as_organizer: allowed,
  });
  if (calendar.account_id === 'agents') return all(no('This comes from Regular Staff'));
  if (event.cancelled) return all(no('The organizer cancelled this event'));
  if (calendar.access !== 'own' && calendar.access !== 'change')
    return all(no('You can only see this calendar'));
  const { guests, guests_can, kind } = event.fields;
  const outlook = calendar.account_id === 'harbour';
  const move = kind.is === 'normal' ? YES : no('Only a normal event can move to another calendar');
  const { organizer } = event;
  if (organizer === null || organizer.me)
    return {
      ...all(YES),
      answer: others(event).length ? YES : no('Nobody else is invited'),
      move_to_calendar: move,
      set_what_guests_can: outlook ? no('Outlook does not have this') : YES,
    };
  const only = no(`Only ${organizer.name} can change this`);
  return {
    ...all(only),
    change_own_fields: YES,
    change_details: guests_can.change ? YES : only,
    invite: !guests_can.see_guests
      ? no('You cannot see the guests, so you cannot add one')
      : guests_can.invite && !outlook
        ? YES
        : no(`Only ${organizer.name} can add guests`),
    answer: guests.some(({ me }) => me) ? YES : no('You are not invited'),
    delete: YES,
  };
}
const others = (event: SampleEvent) => event.fields.guests.filter(({ me, room }) => !me && !room);

const EDITABLE: Readonly<Record<string, Partial<EditableRule>>> = {
  standup: { every: 'weekday' },
  climbing: { weekdays: [2, 4] },
  'sunday-lunch': { step: 2, weekdays: [0] },
  'call-dad': { weekdays: [0] },
  'catch-up': { weekdays: [5] },
  'month-pictures': { every: 'month' },
  leo: { every: 'year' },
  'invoice-hour': { weekdays: [1], ends: { is: 'on', last: '2027-02-22' } },
  'invoice-hour_R20270301T090000': { weekdays: [1] },
  'plan-day': { every: 'weekday' },
  enquiries: { every: 'weekday' },
  'shot-list': { weekdays: [4] },
  speed: { weekdays: [1, 3] },
  invoices: { weekdays: [5] },
};

// ---- The home ---------------------------------------------------------------------------------

/** Answers as the home does, from the sample alone. It changes nothing. */
export class SampleHome {
  private readonly wrong: Wrong;
  private readonly events: readonly SampleEvent[];
  constructor(wrong: Wrong = {}, events: readonly SampleEvent[] = EVENTS) {
    this.wrong = wrong;
    this.events = events;
  }

  setup(): SetupAnswer {
    const choices: CalendarChoices = {
      new_event_calendar_id: null,
      new_event_has_call: true,
      reminders_on: true,
      shows_weekends: true,
      working_hours: { weekdays: [1, 2, 3, 4, 5], from: '09:00', until: '18:00' },
    };
    return {
      accounts: ACCOUNTS.map((one): Account => ({
        ...one,
        person: PERSON,
        state: this.wrong.accounts?.[one.id] ?? { is: 'ready' },
        cannot:
          one.service === 'outlook'
            ? [
                'let_guests_change',
                'let_guests_invite',
                'hold_more_than_one_reminder',
                'hold_usual_reminders',
                'take_off_call',
                'decline_while_away',
                'hold_any_rule',
                'keep_changed_days',
              ]
            : one.service === 'regular_staff'
              ? ['make_calendars', 'follow_calendars', 'import_events']
              : [],
        colour: null,
      })),
      calendars: CALENDARS.map((one): Calendar => {
        const mine: Allowed =
          one.access === 'own' ? YES : no('Only the owner can change this calendar');
        return {
          ...one,
          state: this.wrong.calendars?.[one.id] ?? { is: 'ready' },
          events_left_out: 0,
          rights: {
            rename: mine,
            share: mine,
            delete: one.main ? no('This is the main calendar of the account') : mine,
          },
          colour: one.usual_colour,
          counts_as_my_time: !one.followed && one.account_id !== 'agents',
        };
      }),
      choices,
    };
  }

  days(question: DaysQuestion): DaysAnswer {
    const { dates, time_zone, not_over, at_most, organizer, guest, my_answer } = question;
    const calendars =
      question.calendar_ids ?? CALENDARS.filter(({ shown }) => shown).map(({ id }) => id);
    const words = question.words?.toLowerCase();
    const range = dates && in_zone(dates, time_zone);
    const start = ({ when }: OneTime): Instant => range_of(when, time_zone).from;
    const in_turn = (times: readonly OneTime[]): readonly OneTime[] =>
      not_over
        ? times.toSorted((a, b) => start(a).localeCompare(start(b)))
        : nearest(times, time_zone);
    const found = this.events
      .filter(
        ({ calendar_id, other_calendar_ids, organizer: by, fields }) =>
          [calendar_id, ...other_calendar_ids].some((id) => calendars.includes(id)) &&
          (organizer === undefined || by?.contact_address === organizer) &&
          (guest === undefined || fields.guests.some((one) => one.contact_address === guest)) &&
          (my_answer === undefined || fields.my_answer === my_answer) &&
          (words === undefined ||
            [
              fields.title,
              fields.place,
              fields.notes,
              ...fields.guests.map(({ name }) => name),
            ].some((text) => text?.toLowerCase().includes(words))),
      )
      .flatMap((event) => {
        const times = times_of(event).filter(
          (time) => this.is_read(time, time_zone) && !(not_over && is_over(time, time_zone)),
        );
        if (range) return times.filter(({ when }) => meets(range_of(when, time_zone), range));
        return in_turn(times).slice(0, 1);
      });
    const whole = ({ when }: OneTime): number => (when.is === 'whole_days' ? 0 : 1);
    const kept = at_most === undefined ? found : in_turn(found).slice(0, at_most);
    return {
      events: kept
        .toSorted((a, b) => whole(a) - whole(b) || start(a).localeCompare(start(b)))
        .map((time) => this.on_day(time, time_zone)),
      not_read: dates ? this.not_read(dates, calendars) : [],
      more: kept.length < found.length,
    };
  }

  event({ event_id, day: asked, time_zone }: EventQuestion): EventAnswer {
    const event = this.events.find(({ id }) => id === event_id);
    const time =
      event &&
      (asked === null
        ? nearest(times_of(event), time_zone)[0]
        : times_of(event).find((one) => one.day === asked));
    if (!time) return { is: 'gone' };
    if (!this.is_read(time, time_zone)) return { is: 'not_read' };
    const { day } = time;
    const calendar = this.calendar(event);
    const own = { ...event.fields, ...(day === null ? {} : event.series?.changed.get(day)) };
    const on_day = this.on_day(time, time_zone);
    const opened: OpenEvent = {
      ...own,
      ...on_day,
      editable_rule: !event.fields.rule.length || !EDITABLE[event_id] ? null : rule_of(event_id),
      organizer: event.organizer,
      guest_list_complete: event.fields.guests_can.see_guests,
      reminders_that_count:
        own.reminders.are === 'own' ? own.reminders.reminders : calendar.usual_reminders,
      rights: rights_of(event, calendar),
      copies: this.events
        .filter((one) => one !== event && one.shared_uid === event.shared_uid)
        .map((one): EventCopy => ({
          event_id: one.id,
          day,
          account_id: this.calendar(one).account_id,
          calendar_id: one.calendar_id,
          organizes: one.organizer?.me ?? true,
          my_answer: one.fields.my_answer,
        })),
      refused_change:
        on_day.state.is === 'refused'
          ? {
              days: day === null ? null : 'only_this',
              fields: { title: `${own.title}, again` },
            }
          : null,
      made_at: MADE_AT,
      changed_at: MADE_AT,
    };
    return { is: 'there', event: opened };
  }

  free_times(question: FreeTimesQuestion): FreeTimesAnswer {
    const { contact_addresses, dates, time_zone, minutes, working_hours, without } = question;
    const range = in_zone(dates, time_zone);
    const busy = (of: (calendar: SampleCalendar) => boolean): TimeRange[] =>
      this.events
        .filter(
          ({ fields, cancelled, calendar_id }) =>
            fields.busy &&
            !cancelled &&
            fields.my_answer !== 'no' &&
            of(CALENDARS.find(({ id }) => id === calendar_id)!),
        )
        .flatMap(times_of)
        .filter(({ event, day }) => event.id !== without?.event_id || day !== without.day)
        .map(({ when }) => range_of(when, time_zone))
        .filter((one) => meets(one, range))
        .toSorted((a, b) => a.from.localeCompare(b.from));
    const people = contact_addresses.map((contact_address): BusyPerson => {
      const calendar = CALENDARS.find((one) => one.of_person?.contact_address === contact_address);
      return !calendar || calendar.access === 'nothing'
        ? { contact_address, is: 'cannot_see' }
        : { contact_address, is: 'seen', busy: busy((one) => one === calendar) };
    });
    const taken = [
      ...busy((one) => !one.followed && one.account_id !== 'agents'),
      ...people.flatMap((one) => (one.is === 'seen' ? one.busy : [])),
    ].toSorted((a, b) => a.from.localeCompare(b.from));
    const free: TimeRange[] = [];
    const add = (from: Instant, until: Instant): void => {
      if (Date.parse(until) - Date.parse(from) >= minutes * 60_000) free.push({ from, until });
    };
    for (const day of days_between(dates.from, dates.until)) {
      if (working_hours && !working_hours.weekdays.includes(weekday_of(day))) continue;
      const open = working_hours
        ? {
            from: instant_of(day, working_hours.from, time_zone),
            until: instant_of(day, working_hours.until, time_zone),
          }
        : in_zone({ from: day, until: add_days(day, 1) }, time_zone);
      let from = open.from < NOW ? NOW : open.from;
      for (const one of taken.filter((other) => meets(other, open))) {
        add(from, one.from);
        if (one.until > from) from = one.until;
      }
      add(from, open.until);
    }
    return { free, people };
  }

  private calendar(event: SampleEvent): SampleCalendar {
    return CALENDARS.find(({ id }) => id === event.calendar_id)!;
  }
  private on_day({ event, day, when }: OneTime, time_zone: string): EventOnDay {
    const fields = { ...event.fields, ...(day === null ? {} : event.series?.changed.get(day)) };
    const calendar = this.calendar(event);
    const asked: readonly Contact[] = others(event);
    return {
      event_id: event.id,
      day,
      repeats: event.series ? 'series' : event.day_alone ? 'day_alone' : 'no',
      calendar_id: event.calendar_id,
      other_calendar_ids: event.other_calendar_ids,
      title: fields.title,
      when,
      on_screen:
        when.is === 'whole_days'
          ? null
          : { start: clock_in(when.start.at, time_zone), end: clock_in(when.end.at, time_zone) },
      kind: fields.kind,
      place: fields.place,
      call: fields.call,
      busy: fields.busy,
      my_answer: fields.my_answer,
      has_other_guests: asked.length > 0,
      all_others_declined: asked.length > 0 && others(event).every(({ answer }) => answer === 'no'),
      cancelled: event.cancelled,
      details_hidden: event.details_hidden,
      colour_in_service: event.colour_in_service,
      colour_here: event.colour_here,
      change_details: rights_of(event, calendar).change_details,
      state: this.wrong.events?.[event.id] ?? { is: 'saved' },
    };
  }
  private read_part(calendar_id: string): DayRange | 'all' | null {
    const { account_id } = CALENDARS.find(({ id }) => id === calendar_id)!;
    const state = this.wrong.accounts?.[account_id];
    return state?.is === 'first_import' ? state.read : state?.is === 'off' ? null : 'all';
  }
  private is_read({ event, when }: OneTime, time_zone: string): boolean {
    const part = this.read_part(event.calendar_id);
    return (
      part === 'all' ||
      (part !== null && meets(range_of(when, time_zone), in_zone(part, time_zone)))
    );
  }
  private not_read(dates: DayRange, calendar_ids: readonly string[]): DaysAnswer['not_read'] {
    return calendar_ids.flatMap((calendar_id) => {
      const part = this.read_part(calendar_id);
      if (part === 'all') return [];
      const gaps = part
        ? [
            { from: dates.from, until: part.from < dates.until ? part.from : dates.until },
            { from: part.until > dates.from ? part.until : dates.from, until: dates.until },
          ]
        : [dates];
      return gaps.filter(({ from, until }) => from < until).map((gap) => ({ ...gap, calendar_id }));
    });
  }
}
function rule_of(event_id: string): EditableRule {
  return {
    every: 'week',
    step: 1,
    weekdays: [],
    nth: null,
    ends: { is: 'never' },
    ...EDITABLE[event_id],
  };
}
