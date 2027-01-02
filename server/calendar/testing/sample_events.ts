/** The invented people, calendars and events of the approved design, and each hard case beside them. */
import type {
  AgentOnCalendar,
  CalendarFields,
  Colour,
  Contact,
  Day,
  FieldsInService,
  Guest,
  GuestsCan,
  Instant,
  OriginalStart,
  Reminder,
  Reminders,
  TimeZone,
  When,
} from '../../shared/calendar.ts';
import { add_days, days_between, instant_of, weekday_of } from './sample_time.ts';

export const TIME_ZONE: TimeZone = 'Europe/London';
export const TODAY: Day = '2027-01-12';
export const NOW: Instant = '2027-01-12T10:42:00Z';
/** The days of each series are written out for these dates. Both changes of the clock are in it. */
export const SERIES_DATES = { from: '2026-10-19', until: '2027-05-01' } as const;

// ---- People -----------------------------------------------------------------------------------

const person = (name: string, contact_address: string): Contact => ({
  name,
  contact_address,
  me: false,
});
export const ANA = person('Ana Ruiz', 'ana@northlight.example');
export const TOM = person('Tom Beck', 'tom@northlight.example');
export const NORA = person('Nora Vance', 'nora@northlight.example');
const INES = person('Ines Moreau', 'ines@moreau.example');
const PAUL = person('Paul Lindqvist', 'paul@moreau.example');
const MARA = person('Mara Lind', 'mara@harbour.example');
const LENA = person('Lena Hart', 'lena@hart.example');
const JOEL = person('Joel Adeyemi', 'joel@adeyemi.example');
/** One person has three accounts, and each account knows only its own address as "me". */
const me_in = (contact_address: string): Contact => ({ name: 'You', contact_address, me: true });
const STUDIO_ME = me_in('you@northlight.example');
const HARBOUR_ME = me_in('you@harbour.example');
const coming = (who: Contact, more: Partial<Guest> = {}): Guest => ({
  ...who,
  answer: 'yes',
  optional: false,
  room: false,
  ...more,
});
const not_me = (who: Contact): Contact => ({ ...who, me: false });

// ---- Accounts and calendars -------------------------------------------------------------------

export const ACCOUNTS = [
  { id: 'studio', service: 'google', name: 'you@northlight.example' },
  { id: 'home', service: 'google', name: 'you@example.com' },
  { id: 'harbour', service: 'outlook', name: 'you@harbour.example' },
  { id: 'agents', service: 'regular_staff', name: 'Agent calendars' },
] as const;
export type SampleAccountId = (typeof ACCOUNTS)[number]['id'];

const TEN_MINUTES: Reminder = { minutes_before: 10, by_mail: false };
export interface SampleCalendar extends CalendarFields {
  readonly id: string;
  readonly account_id: SampleAccountId;
  readonly usual_colour: string;
  readonly shown: boolean;
}
function calendar(
  account_id: SampleAccountId,
  id: string,
  name: string,
  usual_colour: string,
  more: Partial<SampleCalendar> = {},
): SampleCalendar {
  const google = account_id === 'studio' || account_id === 'home';
  return {
    id,
    account_id,
    name,
    usual_colour,
    shown: true,
    time_zone: TIME_ZONE,
    main: false,
    holds: 'events',
    access: 'own',
    followed: false,
    of_person: null,
    colour_in_service: null,
    usual_reminders: google ? [TEN_MINUTES] : [],
    makes_calls: google ? 'Google Meet' : account_id === 'harbour' ? 'Teams' : null,
    shared_with: [],
    ...more,
  };
}
const of_other = {
  followed: true,
  access: 'see',
  shared_with: null,
  usual_reminders: [],
  makes_calls: null,
} as const;
const of_agent = { access: 'see', shown: false, shared_with: null } as const;
export const CALENDARS: readonly SampleCalendar[] = [
  calendar('studio', 'work', 'Work', 'colour-6', { main: true }),
  calendar('studio', 'shoots', 'Shoots', 'colour-1', {
    usual_reminders: [1440, 60].map((minutes_before) => ({ minutes_before, by_mail: false })),
  }),
  calendar('studio', 'team', 'Studio team', 'colour-4', {
    shared_with: [ANA, TOM].map(({ contact_address }) => ({
      contact_address: contact_address!,
      access: 'change',
    })),
  }),
  calendar('studio', 'ana', 'Ana Ruiz', 'colour-13', { ...of_other, of_person: ANA }),
  calendar('studio', 'tom', 'Tom Beck', 'colour-8', {
    ...{ ...of_other, of_person: TOM, access: 'busy_times', shown: false },
  }),
  calendar('studio', 'nora', 'Nora Vance', 'colour-steel', {
    ...{ ...of_other, of_person: NORA, access: 'nothing', shown: false },
  }),
  calendar('home', 'personal', 'Personal', 'colour-3', { main: true }),
  calendar('home', 'family', 'Family', 'colour-gold'),
  calendar('home', 'birthdays', 'Birthdays', 'colour-9', { ...of_other, holds: 'birthdays' }),
  calendar('harbour', 'house', 'Harbour House', 'colour-11', { main: true }),
  calendar('agents', 'a-boss', 'The Boss', 'colour-steel', of_agent),
  calendar('agents', 'a-weddings', 'Weddings', 'colour-1', of_agent),
  calendar('agents', 'a-site', 'Studio site', 'colour-14', of_agent),
  calendar('agents', 'a-books', 'Books', 'colour-2', of_agent),
  calendar('agents', 'a-home', 'Home', 'colour-3', of_agent),
];

// ---- Events -----------------------------------------------------------------------------------

export interface SampleEvent {
  readonly id: string;
  readonly calendar_id: string;
  readonly other_calendar_ids: readonly string[];
  readonly fields: FieldsInService;
  readonly colour_in_service: Colour | null;
  readonly colour_here: Colour | null;
  readonly organizer: Contact | null;
  readonly shared_uid: string;
  readonly day_alone: OriginalStart | null;
  readonly cancelled: boolean;
  readonly details_hidden: boolean;
  /** Null for an event that does not repeat. */
  readonly series: SampleSeries | null;
}
export interface SampleSeries {
  /** Each day in `SERIES_DATES` where the rule puts it, also the changed and the deleted ones. */
  readonly days: readonly OriginalStart[];
  readonly changed: ReadonlyMap<OriginalStart, Partial<FieldsInService> & { readonly when: When }>;
  readonly deleted: ReadonlySet<OriginalStart>;
}

/** Times of one day, or up to a later one. */
export function times(
  from: Day,
  start: string,
  end: string,
  more: { readonly until?: Day; readonly zone?: TimeZone; readonly end_zone?: TimeZone } = {},
): When {
  const { until = from, zone = TIME_ZONE, end_zone = zone } = more;
  return {
    is: 'times',
    start: { at: instant_of(from, start, zone), time_zone: zone },
    end: { at: instant_of(until, end, end_zone), time_zone: end_zone },
  };
}
const whole = (first: Day, days = 1): When => ({
  is: 'whole_days',
  first,
  until: add_days(first, days),
});
const CAN_USUAL: GuestsCan = { change: false, invite: true, see_guests: true };
const ONLY_ANSWER: GuestsCan = { change: false, invite: false, see_guests: true };
const own_reminders = (...minutes: number[]): Reminders => ({
  are: 'own',
  reminders: minutes.map((minutes_before) => ({ minutes_before, by_mail: false })),
});
const meet = (code: string) =>
  ({ is: 'of_service', link: `https://meet.google.com/${code}` }) as const;
const teams = (code: string) =>
  ({
    is: 'of_service',
    link: `https://teams.microsoft.com/l/meetup-join/${code}`,
  }) as const;

type More = Partial<Omit<SampleEvent, 'id' | 'calendar_id' | 'fields' | 'series'>>;
function event(
  id: string,
  calendar_id: string,
  title: string,
  when: When,
  fields: Partial<FieldsInService> = {},
  {
    series,
    ...more
  }: More & { readonly series?: Partial<SampleSeries> & Pick<SampleSeries, 'days'> } = {},
): SampleEvent {
  const guests = fields.guests ?? [];
  return {
    id,
    calendar_id,
    other_calendar_ids: [],
    shared_uid: `${id}@sample.example`,
    fields: {
      title,
      when,
      rule: [],
      place: '',
      notes: '',
      call: null,
      guests,
      guests_can: CAN_USUAL,
      kind: { is: 'normal' },
      reminders: { are: 'usual' },
      busy: when.is === 'times',
      visibility: 'default',
      my_answer: guests.find(({ me }) => me)?.answer ?? null,
      ...fields,
    },
    organizer: guests.length ? STUDIO_ME : null,
    day_alone: null,
    cancelled: false,
    details_hidden: false,
    colour_in_service: null,
    colour_here: null,
    series: series ? { changed: new Map(), deleted: new Set(), ...series } : null,
    ...more,
  };
}
/** A series in the zone of London, on the days that `on` picks. */
function repeats(
  id: string,
  calendar_id: string,
  title: string,
  [first, start, end]: readonly [Day, string, string],
  rule: string,
  on: (day: Day) => boolean,
  fields: Partial<FieldsInService> = {},
  more: More & {
    readonly changed?: Readonly<Record<Day, Partial<FieldsInService> & { readonly when: When }>>;
    readonly deleted?: readonly Day[];
  } = {},
): SampleEvent {
  const { changed = {}, deleted = [], ...rest } = more;
  const name = (day: Day) => instant_of(day, start, TIME_ZONE);
  const lines = { rule: [`RRULE:${rule}`], ...fields };
  return event(id, calendar_id, title, times(first, start, end), lines, {
    ...rest,
    series: {
      days: days_between(first, SERIES_DATES.until).filter(on).map(name),
      changed: new Map(Object.entries(changed).map(([day, one]) => [name(day), one])),
      deleted: new Set(deleted.map(name)),
    },
  });
}
const is_weekday = (day: Day): boolean => ![0, 6].includes(weekday_of(day));
const on_weekdays =
  (...weekdays: number[]) =>
  (day: Day) =>
    weekdays.includes(weekday_of(day));

const shoot = (
  day: Day,
  start: string,
  end: string,
  title: string,
  place: string,
  guests: readonly Guest[] = [],
): SampleEvent => event(`shoot-${day}`, 'shoots', title, times(day, start, end), { place, guests });
const busy_tom = (day: Day, start: string, end: string): SampleEvent =>
  event(`tom-${day}-${start}`, 'tom', '', times(day, start, end), {}, { details_hidden: true });

const mine = coming(STUDIO_ME);
const by_mara = { organizer: MARA } as const;
const at_harbour = (answer: Guest['answer'], ...others: Guest[]): Partial<FieldsInService> => ({
  guests: [coming(MARA), coming(HARBOUR_ME, { answer }), ...others],
  guests_can: ONLY_ANSWER,
});
const WEEKDAYS = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';

/** As in the approved design. The week of `TODAY` and its month stay as they are there. */
const OF_THE_DESIGN: readonly SampleEvent[] = [
  repeats('standup', 'work', 'Standup', ['2026-11-02', '09:30', '09:45'], WEEKDAYS, is_weekday, {
    call: meet('nls-stnd-upa'),
    guests: [mine, coming(ANA), coming(TOM)],
    reminders: own_reminders(5),
  }),
  event('album-review', 'work', 'Album review', times('2027-01-11', '11:00', '12:00'), {
    guests: [mine, coming(ANA)],
    place: 'Studio, back room',
  }),
  event('lunch-priya', 'personal', 'Lunch with Priya', times('2027-01-11', '12:30', '13:30'), {
    place: 'Corner Kitchen',
  }),
  event('edit-gallery', 'work', 'Edit the Adeyemi gallery', times('2027-01-11', '14:00', '17:30'), {
    notes: '400 pictures left. Deliver on Friday.',
  }),
  event('print-run', 'ana', 'Print run', times('2027-01-11', '15:00', '16:00')),
  event('website', 'work', 'Website review', times('2027-01-12', '11:00', '11:45'), {
    call: { ...meet('web-revw-nls'), phones: [{ number: '+44 20 7946 0123', code: '482915' }] },
    reminders: own_reminders(10),
    guests: [mine, coming(ANA), coming(TOM, { answer: 'waiting' })],
    notes: 'Look at the new **gallery pages** together.\n- Speed on a phone\n- The price page',
  }),
  event('printer', 'work', 'Call the printer', times('2027-01-12', '13:00', '13:30'), {
    place: '+44 20 7946 0100',
    reminders: own_reminders(10),
  }),
  shoot('2027-01-12', '14:30', '16:00', 'Walk through Orchard House', 'Orchard House, Mill Lane', [
    mine,
    coming(INES),
    coming(PAUL),
  ]),
  event('sample-albums', 'ana', 'Sample albums', times('2027-01-12', '14:00', '15:00')),
  repeats(
    'climbing',
    'personal',
    'Climbing',
    ['2026-12-01', '18:00', '19:30'],
    'FREQ=WEEKLY;BYDAY=TU,TH',
    on_weekdays(2, 4),
    { place: 'The Wall' },
    {
      changed: { '2027-02-09': { when: times('2027-02-10', '18:00', '19:30') } },
      deleted: ['2027-02-11'],
    },
  ),
  event('quote', 'work', 'Quote for Ines and Paul', times('2027-01-13', '10:30', '11:15'), {
    notes: 'Two cameras, one assistant.',
  }),
  event(
    'spring-first',
    'house',
    'Spring shoot, first look',
    times('2027-01-13', '11:30', '12:30'),
    { ...at_harbour('waiting', coming(JOEL)), call: teams('spring') },
    by_mara,
  ),
  event('portrait-test', 'work', 'Portrait test', times('2027-01-13', '14:00', '15:00'), {
    place: 'Studio',
    guests: [mine, coming(ANA, { answer: 'no' }), coming(TOM, { answer: 'no' })],
  }),
  event('prints', 'personal', 'Collect the prints', times('2027-01-13', '16:00', '16:15')),
  event('dinner', 'family', "Dinner at Mum's", times('2027-01-13', '19:00', '21:00')),
  shoot('2027-01-14', '10:00', '13:00', 'Engagement shoot, Lena and Max', 'Harbour steps', [
    mine,
    coming(LENA),
    coming(ANA),
  ]),
  event('dentist', 'personal', 'Dentist', times('2027-01-14', '14:30', '15:15'), {
    visibility: 'private',
    place: 'Mill Lane 4',
  }),
  event('paper', 'team', 'Order paper and ink', times('2027-01-14', '15:30', '16:00')),
  event(
    'portfolio',
    'house',
    'Portfolio night',
    times('2027-01-14', '18:30', '21:00'),
    { ...at_harbour('maybe'), place: 'Harbour House' },
    by_mara,
  ),
  event(
    'season',
    'team',
    'Plan the spring season',
    times('2027-01-15', '10:00', '11:00'),
    { guests: [coming(ANA), mine, coming(TOM)] },
    { organizer: ANA },
  ),
  event('deliver', 'work', 'Deliver the Adeyemi gallery', times('2027-01-15', '11:15', '11:45')),
  event(
    'team-lunch',
    'team',
    'Team lunch',
    times('2027-01-15', '12:30', '14:00'),
    { place: 'Corner Kitchen', guests: [coming(TOM), mine, coming(ANA)] },
    { organizer: TOM },
  ),
  event(
    'price-workshop',
    'house',
    'Price workshop',
    times('2027-01-15', '15:00', '16:00'),
    at_harbour('no'),
    by_mara,
  ),
  shoot('2027-01-16', '11:00', '19:00', 'Wedding, Hale and Okoro', "St Anne's and the Boathouse"),
  repeats(
    'sunday-lunch',
    'family',
    'Sunday lunch',
    ['2027-01-17', '13:00', '15:00'],
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU',
    (day) => days_between('2027-01-17', day).length % 14 === 0,
  ),
  repeats(
    'call-dad',
    'personal',
    'Call Dad',
    ['2026-12-06', '17:30', '18:00'],
    'FREQ=WEEKLY;BYDAY=SU',
    on_weekdays(0),
  ),
  event('at-studio', 'work', 'Studio', whole('2027-01-11', 3), {
    kind: { is: 'working_location', place: 'office' },
  }),
  event('at-home', 'work', 'Home', whole('2027-01-14', 2), {
    kind: { is: 'working_location', place: 'home' },
  }),
  event('proofs', 'work', 'Album proofs are due', whole('2027-01-13')),
  event(
    'leo',
    'birthdays',
    "Leo's birthday",
    whole('2027-01-14'),
    { rule: ['RRULE:FREQ=YEARLY'], kind: { is: 'birthday' } },
    { series: { days: ['2027-01-14'] } },
  ),
  event('sample-sale', 'team', 'Sample sale', whole('2027-01-14')),
  event('school-trip', 'family', 'School trip, Leo', whole('2027-01-14')),
  event('ana-away', 'ana', 'Ana is away', whole('2027-01-15', 4), {
    busy: true,
    kind: { is: 'out_of_office', declines: 'none', message: '', since: null },
  }),
  ...[
    busy_tom('2027-01-11', '10:00', '12:30'),
    busy_tom('2027-01-11', '14:00', '15:30'),
    busy_tom('2027-01-12', '12:00', '13:00'),
    busy_tom('2027-01-12', '15:30', '17:00'),
    busy_tom('2027-01-13', '09:45', '11:00'),
    busy_tom('2027-01-13', '15:00', '17:30'),
    busy_tom('2027-01-14', '13:30', '15:00'),
    busy_tom('2027-01-15', '11:00', '12:00'),
    busy_tom('2027-01-18', '09:00', '11:30'),
    busy_tom('2027-01-19', '13:00', '16:00'),
    busy_tom('2027-01-20', '10:00', '12:00'),
    busy_tom('2027-01-21', '14:00', '15:00'),
  ],
  event('print-run-2', 'ana', 'Print run', times('2027-01-20', '13:00', '14:30')),
  event('fair', 'team', 'Photo fair, Lisbon', whole('2027-01-20', 3)),
  event(
    'flight-out',
    'personal',
    'Flight to Lisbon',
    times('2027-01-19', '17:10', '20:05', { end_zone: 'Europe/Lisbon' }),
    { place: 'Gate B22' },
  ),
  event(
    'brooklyn',
    'work',
    'Call with the Brooklyn lab',
    times('2027-01-19', '10:00', '10:45', { zone: 'America/New_York' }),
    {
      guests: [mine, coming(JOEL)],
      reminders: own_reminders(10),
      place: 'https://zoom.us/j/5550142233',
      call: { is: 'other', link: 'https://zoom.us/j/5550142233' },
    },
  ),
  repeats(
    'catch-up',
    'house',
    'Harbour House catch-up',
    ['2027-01-15', '16:30', '17:00'],
    'FREQ=WEEKLY;BYDAY=FR',
    on_weekdays(5),
    {
      ...at_harbour('waiting'),
      call: { ...teams('weekly'), phones: [{ number: '+44 20 7946 0456', code: null }] },
    },
    {
      ...by_mara,
      changed: { '2027-02-19': { when: times('2027-02-18', '16:30', '17:00') } },
      deleted: ['2027-03-05'],
    },
  ),
  event('flight-home', 'personal', 'Flight home', times('2027-01-22', '19:30', '22:25')),
  event('budget', 'work', 'Budget for 2027', times('2027-01-18', '13:00', '14:30'), {
    guests: [mine, coming(TOM)],
  }),
  repeats(
    'month-pictures',
    'team',
    'Month in pictures',
    ['2026-12-25', '15:00', '16:00'],
    'FREQ=MONTHLY',
    (day) => day.endsWith('-25'),
    {},
    { changed: { '2027-02-25': { when: times('2027-03-02', '15:00', '16:00') } } },
  ),
  event('boathouse', 'work', 'Call with the Boathouse', times('2027-01-06', '11:00', '11:30')),
  event('theatre', 'family', 'Theatre', times('2027-01-08', '19:30', '22:00'), {
    place: 'Old Vic Street',
  }),
  event('lens', 'work', 'Lens rental back', times('2027-01-07', '16:00', '16:30')),
  event('tax', 'work', 'Tax return', whole('2027-01-29')),
  event(
    'spring-final',
    'house',
    'Spring shoot, final list',
    times('2027-01-27', '15:00', '16:00'),
    at_harbour('waiting'),
    by_mara,
  ),
  shoot('2026-12-19', '11:00', '21:00', 'Wedding, Marsh', 'Old Mill'),
  shoot('2027-01-03', '12:00', '15:00', 'Baby pictures, Nair', 'Studio'),
  shoot('2027-01-09', '10:00', '20:00', 'Wedding, Adeyemi', 'Townhall'),
  shoot('2027-01-23', '12:00', '22:00', 'Wedding, Silva and Crane', 'Glass Barn'),
  shoot('2027-01-26', '09:30', '12:00', 'Team portraits, Fern & Co', 'Fern & Co, 3rd floor'),
  shoot('2027-01-30', '11:00', '21:00', 'Wedding, Park and Dunne', 'Kelso Hall'),
  shoot('2027-02-06', '14:00', '17:00', 'Engagement shoot, Ines and Paul', 'Orchard House'),
  shoot('2027-02-13', '11:00', '22:00', 'Wedding, Brandt', 'Boathouse'),
  shoot('2027-02-18', '10:00', '13:00', 'Album cover', 'Studio'),
  shoot('2027-02-27', '11:00', '22:00', 'Wedding, Osei and Lund', 'Kelso Hall'),
  shoot('2027-03-06', '11:00', '22:00', 'Wedding, Tran', 'Glass Barn'),
];

// ---- Agents -----------------------------------------------------------------------------------

const manager = (id: string, name: string): AgentOnCalendar => ({
  kind: 'manager',
  id,
  name,
  ticket_id: null,
});
const BOSS: AgentOnCalendar = { kind: 'chief', id: 'chief', name: 'The Boss', ticket_id: null };
const WEDDINGS = manager('m_weddings', 'Weddings');
const SITE = manager('m_site', 'Studio site');
const runs = (agent: AgentOnCalendar) =>
  ({ busy: false, kind: { is: 'agent_run', agent } }) as const;
const ticket_due = (
  id: string,
  calendar_id: string,
  title: string,
  day: Day,
  by: AgentOnCalendar,
) =>
  event(id, calendar_id, title, whole(day), {
    kind: { is: 'deadline', agent: { ...by, ticket_id: `t_${id}` } },
  });
const OF_AGENTS: readonly SampleEvent[] = [
  repeats(
    'plan-day',
    'a-boss',
    'Plan the day',
    ['2026-11-02', '07:30', '07:30'],
    WEEKDAYS,
    is_weekday,
    runs(BOSS),
  ),
  repeats(
    'enquiries',
    'a-weddings',
    'Read new enquiries',
    ['2026-11-02', '08:30', '08:30'],
    WEEKDAYS,
    is_weekday,
    runs(WEDDINGS),
  ),
  repeats(
    'shot-list',
    'a-weddings',
    'Shot list for the weekend',
    ['2026-11-05', '17:00', '17:00'],
    'FREQ=WEEKLY;BYDAY=TH',
    on_weekdays(4),
    runs(WEDDINGS),
  ),
  repeats(
    'speed',
    'a-site',
    'Check the speed',
    ['2026-11-02', '12:15', '12:15'],
    'FREQ=WEEKLY;BYDAY=MO,WE',
    on_weekdays(1, 3),
    runs(SITE),
  ),
  repeats(
    'invoices',
    'a-books',
    'Chase late invoices',
    ['2026-11-06', '09:00', '09:00'],
    'FREQ=WEEKLY;BYDAY=FR',
    on_weekdays(5),
    runs(manager('m_books', 'Books')),
  ),
  ticket_due('gallery', 'a-weddings', 'Gallery for Ines and Paul', '2027-01-13', WEDDINGS),
  ticket_due('price-list', 'a-weddings', 'Price list for 2028', '2027-01-15', WEDDINGS),
  ticket_due('blog', 'a-site', 'Move the blog', '2027-01-12', SITE),
];

// ---- Hard cases that the design does not show ------------------------------------------------

/** None of them is in January 2027, so the pictures of the design still fit. */
const HARD: readonly SampleEvent[] = [
  // The clock goes back: five hours long, and 01:30 comes twice.
  event(
    'clock-back',
    'shoots',
    'Night pictures of the harbour',
    times('2026-10-24', '23:00', '03:00', { until: '2026-10-25' }),
  ),
  // 30 minutes long, from 01:45 before the clock goes back to 01:15 after it.
  event('clock-twice', 'work', 'Copy the night pictures', {
    is: 'times',
    start: { at: '2026-10-25T00:45:00Z', time_zone: TIME_ZONE },
    end: { at: '2026-10-25T01:15:00Z', time_zone: TIME_ZONE },
  }),
  // The clock goes forward: two hours long, and 01:30 does not exist.
  event('clock-forward', 'shoots', 'Before sunrise', times('2027-03-28', '00:30', '03:30')),
  // A series that somebody split on 1 March, with "this and following". Google names the second so.
  repeats(
    'invoice-hour',
    'work',
    'Invoice hour',
    ['2027-02-01', '09:00', '10:00'],
    'FREQ=WEEKLY;BYDAY=MO;UNTIL=20270301T085959Z',
    (day) => on_weekdays(1)(day) && day < '2027-03-01',
  ),
  repeats(
    'invoice-hour_R20270301T090000',
    'work',
    'Invoice hour',
    ['2027-03-01', '10:00', '11:00'],
    'FREQ=WEEKLY;BYDAY=MO',
    on_weekdays(1),
  ),
  // Somebody was invited to this one day of a series, and does not see the rest.
  event(
    'tasting',
    'work',
    'Tasting at the Boathouse',
    times('2027-02-17', '12:00', '13:00'),
    { guests: [coming(INES), coming(STUDIO_ME, { answer: 'waiting' })] },
    { organizer: INES, day_alone: '2027-02-16T12:00:00Z' },
  ),
  // One meeting in two accounts: two events with one shared id.
  event(
    'joint',
    'work',
    'Studio meets Harbour House',
    times('2027-02-03', '10:00', '11:00'),
    { guests: [mine, coming(MARA), coming(not_me(HARBOUR_ME))], call: meet('jnt-plan-nls') },
    { shared_uid: 'joint@sample.example' },
  ),
  event(
    'joint-copy',
    'house',
    'Studio meets Harbour House',
    times('2027-02-03', '10:00', '11:00'),
    {
      guests: [coming(not_me(STUDIO_ME)), coming(MARA), coming(HARBOUR_ME)],
      guests_can: ONLY_ANSWER,
      call: { is: 'other', link: 'https://meet.google.com/jnt-plan-nls' },
      place: 'https://meet.google.com/jnt-plan-nls',
    },
    { organizer: not_me(STUDIO_ME), shared_uid: 'joint@sample.example' },
  ),
  // One event in two calendars of one account: one event.
  event(
    'open-day',
    'work',
    'Open day',
    times('2027-03-10', '10:00', '16:00'),
    {},
    { other_calendar_ids: ['team'], colour_in_service: '#d50000' },
  ),
  event(
    'party',
    'personal',
    'Party after the wedding',
    times('2027-02-13', '22:30', '02:00', { until: '2027-02-14' }),
    {},
    { colour_in_service: '#33b679', colour_here: 'colour-3' },
  ),
  event(
    'build-up',
    'team',
    'Build the stand',
    times('2027-02-16', '14:00', '12:00', { until: '2027-02-18' }),
  ),
  // All answers, somebody optional, a room that said yes, and a guest whose address nobody shows.
  event('all-answers', 'work', 'Pick the cover', times('2027-02-04', '14:00', '15:00'), {
    guests: [
      mine,
      coming(ANA),
      coming(TOM, { answer: 'maybe' }),
      coming(INES, { answer: 'no', optional: true }),
      coming(PAUL, { answer: 'waiting' }),
      coming({ name: 'A guest', contact_address: null, me: false }, { answer: 'waiting' }),
      coming(person('Back room', 'back-room@northlight.example'), { room: true }),
    ],
    guests_can: { change: true, invite: true, see_guests: true },
    reminders: {
      are: 'own',
      reminders: [0, 10, 60, 1440, 10080].map((minutes_before) => ({
        minutes_before,
        by_mail: minutes_before === 1440,
      })),
    },
  }),
  // The organizer hides the list, so this copy holds only two guests and nobody can be invited.
  event(
    'hidden-list',
    'work',
    'Talk for photographers',
    times('2027-02-05', '18:00', '19:30'),
    {
      guests: [coming(JOEL), mine],
      guests_can: { change: false, invite: true, see_guests: false },
    },
    { organizer: JOEL },
  ),
  event(
    'cancelled',
    'house',
    'Stock count',
    times('2027-02-05', '09:00', '10:00'),
    at_harbour('yes'),
    { ...by_mara, cancelled: true },
  ),
  // The last working day of each month. The editor cannot show this rule.
  repeats(
    'close-books',
    'work',
    'Close the books',
    ['2027-02-26', '16:00', '17:00'],
    'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
    (day) => ['2027-02-26', '2027-03-31', '2027-04-30'].includes(day),
  ),
  event(
    'away',
    'work',
    'Out of office',
    times('2027-02-22', '00:00', '00:00', { until: '2027-02-24' }),
    {
      kind: {
        is: 'out_of_office',
        declines: 'new',
        message: 'I am out of office. I answer when I am back.',
        since: '2027-01-08T09:00:00Z',
      },
    },
  ),
  event('focus', 'work', 'Edit in peace', times('2027-02-24', '09:00', '12:00'), {
    kind: { is: 'focus_time' },
  }),
  event('hotel', 'personal', 'Hotel Aurora, Lisbon', whole('2027-02-19', 2), {
    kind: { is: 'from_mail' },
    place: 'Reception, +351 21 555 0142, room 4',
  }),
];

/** At least 60 events in a week, and 300 in March 2027. No other event of the sample is that close. */
export const MANY: readonly SampleEvent[] = days_between('2027-02-01', '2027-05-01').flatMap(
  (day) => {
    const titles = ['Call', 'Edit', 'Shoot', 'Review', 'Lunch', 'Print', 'Plan', 'Visit'];
    const calendars = ['work', 'shoots', 'team', 'personal', 'family', 'house', 'ana'];
    const at = Number(day.slice(8)) * 7;
    return Array.from({ length: is_weekday(day) ? 12 : 4 }, (_, index) => {
      const pick = at + index * 5;
      const calendar_id = calendars[pick % calendars.length]!;
      const title = `${titles[pick % titles.length]} ${index + 1}`;
      const start = 480 + index * 45 + (pick % 4) * 15;
      const clock = (minute: number) =>
        `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
      const when =
        index === 11
          ? whole(day, 1 + (pick % 3))
          : times(day, clock(start), clock(start + 30 + (pick % 3) * 30));
      return event(`many-${day}-${index}`, calendar_id, title, when);
    });
  },
);

export const EVENTS: readonly SampleEvent[] = [...OF_THE_DESIGN, ...OF_AGENTS, ...HARD];
/** Made and changed at these times, all of them. */
export const MADE_AT: Instant = '2026-10-01T08:00:00Z';
