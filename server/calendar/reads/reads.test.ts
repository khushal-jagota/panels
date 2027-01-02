/** The answers that the sample calendar does not prove. */
import { afterEach, expect, test, vi } from 'vitest';
import type { Guest } from '../../shared/calendar.ts';
import { BY_PERSON, PERSON, small_home } from '../testing/home.ts';
import { invented_calendar, invented_event } from '../testing/invented_service.ts';

afterEach(() => void vi.useRealTimers());
const LONDON = 'Europe/London';
const guest = (name: string | null, contact_address: string, more = {}): Guest => ({
  ...{ name, contact_address, me: false, answer: 'yes', optional: false, room: false },
  ...more,
});

// The agreed row: "A limit on dates: No."
test('an event of 1995 shows, and a weekly series shows in 2060', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  home.google.put(
    invented_event('work', 'First wedding', '1995-06-10T11:00:00Z'),
    invented_event('work', 'Choir', '1995-01-03T18:00:00Z', { rule: ['RRULE:FREQ=WEEKLY'] }),
  );
  await home.open();
  expect(home.titles('1995-06-10', '1995-06-14')).toEqual([
    '1995-06-10T12:00 First wedding',
    '1995-06-13T18:00 Choir',
  ]);
  // The same clock time, in winter and in summer.
  expect(home.titles('2060-01-01', '2060-01-14')).toEqual([
    '2060-01-06T18:00 Choir',
    '2060-01-13T18:00 Choir',
  ]);
  expect(home.titles('2060-07-06', '2060-07-07')).toEqual(['2060-07-06T18:00 Choir']);
});

// Risk: a date in a list of files is wrong, or it never moves on to the next day of its series.
test('the date of an event says until when it holds', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const { events } = home;
  home.google.put(
    invented_event('work', 'Runs', '2027-01-05T10:00:00Z', { rule: ['RRULE:FREQ=WEEKLY;COUNT=3'] }),
    invented_event('work', 'Over', '2026-12-01T10:00:00Z', { rule: ['RRULE:FREQ=DAILY;COUNT=2'] }),
    invented_event('work', 'Day', '2027-01-12T00:00:00Z', {
      when: { is: 'whole_days', first: '2027-01-12', until: '2027-01-13' },
    }),
  );
  await home.open();
  const all = { dates: null, time_zone: LONDON, calendar_ids: null };
  const ids = new Map(
    events.days(PERSON, all).events.map(({ title, event_id }) => [title, event_id]),
  );
  const look = () =>
    events
      .dates_of(PERSON, [
        ...['Runs', 'Over', 'Day'].map((name) => ({ event_id: ids.get(name)!, day: null })),
        { event_id: ids.get('Runs')!, day: '2027-01-05T10:00:00Z' },
        { event_id: 'nobody', day: null },
      ])
      .map(({ when, holds_until }) => [
        when && (when.is === 'times' ? when.start.at : when.first),
        holds_until,
      ]);
  // It is 10:42, so the day of today still runs.
  expect(look()).toEqual([
    ['2027-01-12T10:00:00Z', '2027-01-12T11:00:00Z'],
    ['2026-12-02T10:00:00Z', null],
    ['2027-01-12', '2027-01-13T00:00:00Z'],
    ['2027-01-05T10:00:00Z', null],
    [null, null],
  ]);
  await home.wait(18 * 60);
  expect(look()[0]).toEqual(['2027-01-19T10:00:00Z', '2027-01-19T11:00:00Z']);
});

// Risk: a search for people shows a room, one person twice, or a meeting that is still to come.
test('guests stand once each, with the last event that is over', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const ana = guest('Ana Ruiz', 'ana@northlight.example');
  home.google.put(
    invented_event('work', 'Old', '2026-12-01T10:00:00Z', { guests: [ana] }),
    invented_event('work', 'Weekly', '2026-12-02T10:00:00Z', {
      rule: ['RRULE:FREQ=WEEKLY'],
      guests: [
        guest(null, 'Ana@Northlight.example'),
        guest('Back room', 'room@northlight.example', { room: true }),
      ],
    }),
    invented_event('work', 'Later', '2027-02-01T10:00:00Z', {
      guests: [ana, guest('Tom Beck', 'tom@northlight.example')],
    }),
    invented_event('work', 'Cancelled', '2027-01-02T10:00:00Z', {
      ...{ cancelled: true, guests: [guest('Tom Beck', 'tom@northlight.example')] },
    }),
  );
  await home.open();
  const found = home.events.guests(PERSON);
  expect(
    found.map(({ contact_address, ...one }) => ({ ...one, key: contact_address.toLowerCase() })),
  ).toEqual([
    { key: 'ana@northlight.example', name: 'Ana Ruiz', last_event_at: '2027-01-06T10:00:00Z' },
    { key: 'tom@northlight.example', name: 'Tom Beck', last_event_at: null },
  ]);
});

// Risk: somebody gets an invitation at a time at which a person is not free.
test('free times ask the service for others, and count only my own calendars', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const home = await small_home(
    invented_calendar('work', { main: true }),
    invented_calendar('club', { followed: true, access: 'see' }),
  );
  const { google, events } = home;
  const weekly = { rule: ['RRULE:FREQ=WEEKLY'], busy: false };
  const broken = { calendar_id: 'work', event_id: 'Flexible', day: '2027-01-19T15:00:00Z' };
  google.put(
    invented_event('work', 'Mine', '2027-01-19T10:00:00Z', {
      guests: [guest('Ana Ruiz', 'ana@northlight.example')],
    }),
    invented_event('club', 'Club night', '2027-01-19T11:00:00Z'),
    invented_event('work', 'Flexible', '2027-01-12T15:00:00Z', weekly),
    { is: 'unreadable', outside: broken, why: 'No time.' },
  );
  google.busy.set('ana@northlight.example', {
    is: 'seen',
    busy: [
      { from: '2027-01-19T10:00:00Z', until: '2027-01-19T11:00:00Z' },
      { from: '2027-01-19T12:00:00Z', until: '2027-01-19T13:00:00Z' },
    ],
  });
  await home.open();
  const question = {
    contact_addresses: ['ana@northlight.example', 'nora@northlight.example'],
    dates: { from: '2027-01-19', until: '2027-01-20' },
    time_zone: LONDON,
    minutes: 60,
    working_hours: { weekdays: [2], from: '09:00', until: '17:00' },
  };
  const hours = async (more = {}) => {
    const answer = await events.free_times(PERSON, { ...question, ...more });
    expect(answer.people[1]).toMatchObject({ is: 'cannot_see' });
    return answer.free.map(({ from, until }) => `${from.slice(11, 16)} ${until.slice(11, 16)}`);
  };
  // The day of "Flexible" could not be read, so nobody says that it is free.
  expect(await hours()).toEqual(['09:00 10:00', '11:00 12:00', '13:00 15:00', '16:00 17:00']);
  const mine = events
    .days(PERSON, { dates: question.dates, time_zone: LONDON, calendar_ids: null })
    .events.find(({ title }) => title === 'Mine')!;
  const without = { event_id: mine.event_id, day: null };
  expect(await hours({ without })).toEqual(['09:00 12:00', '13:00 15:00', '16:00 17:00']);
  const club = events.setup(PERSON).calendars.find(({ name }) => name === 'club')!;
  events.set_up(BY_PERSON, { is: 'counts_as_my_time', calendar_id: club.id, counts: true });
  expect(await hours({ without })).toEqual(['09:00 11:00', '13:00 15:00', '16:00 17:00']);
});

// Risk: another program reads the file as a series with the wrong days.
test('an event file holds the rule, the changed days and the zone', async () => {
  const home = await small_home(invented_calendar('work', { main: true }));
  const id = { calendar_id: 'work', event_id: 'Run' };
  home.google.put(
    invented_event('work', 'Run', '2027-01-12T09:00:00Z', {
      ...{ rule: ['RRULE:FREQ=WEEKLY'], title: 'Run; slow, easy' },
      notes: `First line\nSecond line ${'é'.repeat(60)}`,
    }),
    invented_event('work', 'Run', '2027-01-20T10:00:00Z', { day: '2027-01-19T09:00:00Z' }),
    { is: 'deleted', outside: { ...id, day: '2027-01-26T09:00:00Z' } },
  );
  await home.open();
  const { events } = home;
  const [run] = events.days(PERSON, {
    ...{ dates: null, time_zone: LONDON, calendar_ids: null },
  }).events;
  const file = events.event_file(PERSON, {
    event_id: run!.event_id,
    day: null,
    time_zone: LONDON,
  })!;
  expect(file.name).toBe('Run slow easy.ics');
  const lines = file.text.split('\r\n');
  expect(Math.max(...lines.map((line) => Buffer.byteLength(line)))).toBeLessThanOrEqual(75);
  const whole = file.text.replaceAll('\r\n ', '').split('\r\n');
  expect(whole).toEqual(
    expect.arrayContaining([
      'UID:Run@sample.example',
      'DTSTART;TZID=Europe/London:20270112T090000',
      'RRULE:FREQ=WEEKLY',
      'SUMMARY:Run\\; slow\\, easy',
      'EXDATE;TZID=Europe/London:20270126T090000',
      'RECURRENCE-ID;TZID=Europe/London:20270119T090000',
      'DTSTART;TZID=Europe/London:20270120T100000',
      // The clock goes forward at one in the morning.
      'DTSTART:20270328T010000',
    ]),
  );
  expect(whole).toContain(`DESCRIPTION:First line\\nSecond line ${'é'.repeat(60)}`);
  expect(whole.filter((line) => line === 'BEGIN:VEVENT')).toHaveLength(2);
});
