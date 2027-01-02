/** What a change does to the copy, and how it goes back. Nothing here goes out to a service. */
import { afterEach, expect, test, vi } from 'vitest';
import type {
  ChangedFields,
  EventData,
  EventFields,
  OriginalStart,
  SeriesDays,
} from '../shared/calendar.ts';
import type { Line, Written } from '../things/index.ts';
import { BY_PERSON, PERSON, small_home } from './testing/home.ts';
import { InventedAccount, invented_calendar, invented_event } from './testing/invented_service.ts';
import type { EventAbout, EventChange } from './write.ts';

afterEach(() => void vi.useRealTimers());
const WEEKLY = { rule: ['RRULE:FREQ=WEEKLY;COUNT=6'] };
const FIRST = '2027-01-12T09:00:00Z';
const at = (day: string, clock: string): Pick<EventFields, 'when'> => ({
  when: {
    is: 'times',
    start: { at: `${day}T${clock}:00Z`, time_zone: 'Europe/London' },
    end: { at: `${day}T${clock.replace(':0', ':3')}:00Z`, time_zone: 'Europe/London' },
  },
});

async function home_with_a_run() {
  const home = await small_home(invented_calendar('work', { main: true }));
  home.google.put(
    invented_event('work', 'Run', FIRST, WEEKLY),
    invented_event('work', 'Run', '2027-01-27T09:00:00Z', {
      ...{ day: '2027-01-26T09:00:00Z', title: 'Run late' },
    }),
    invented_event('work', 'Review', '2027-01-12T15:00:00Z', { place: 'Back room' }),
  );
  await home.open();
  const { events, database } = home;
  const find = (title: string, day: string) =>
    events
      .days(PERSON, {
        ...{ time_zone: 'UTC', calendar_ids: null },
        dates: { from: day, until: `${day.slice(0, 8)}${Number(day.slice(8)) + 1}` },
      })
      .events.find((one) => one.title === title)!;
  let acts = 0;
  const write = (...changes: Omit<EventChange, 'number' | 'writer'>[]): Written<EventData> =>
    database.write((tx) =>
      events.write(
        tx,
        { id: `act ${++acts}`, by: BY_PERSON },
        changes.map((one, number) => ({ ...one, number, writer: 'event' })),
      ),
    );
  const change = (
    id: string | null,
    part: OriginalStart | null,
    days: SeriesDays | null,
    saw: ChangedFields | null,
    wants: ChangedFields | null,
  ) => {
    const about: EventAbout = { kind: 'event', id, field: null, part };
    const data = (fields: ChangedFields | null) => fields && { days, fields };
    return write({ about: [about], saw: data(saw), wants: data(wants) });
  };
  /** As the shared record takes an act back: the newest line first. */
  const undo = (lines: readonly Line<EventData>[]) =>
    write(
      ...lines.toReversed().map(({ about, before, after, together }) => ({
        ...{ about, saw: after, wants: before, way_back: { is: 'undo', act: 'x' } as const },
        ...(together !== undefined && { together }),
      })),
    );
  const all = () => home.titles('2027-01-01', '2027-03-01').map((one) => one.slice(5));
  return { ...home, find, change, undo, all };
}

// Risk: a reading puts the old words back while the change of a person still waits to go out.
test('a change shows at once, and a reading changes only what the person did not', async () => {
  const { find, change, google, events, account_id } = await home_with_a_run();
  const { event_id } = find('Review', '2027-01-12');
  const written = change(event_id, null, null, { title: 'Review' }, { title: 'Final review' });
  expect(written).toMatchObject({
    lines: [{ what: 'changed', before: { fields: { title: 'Review' } }, goes_out: {} }],
  });
  google.change(google.event('work', 'Review'), { title: 'Review two', place: 'Front room' });
  await events.look_now(account_id, { by: null });
  const now = () => find('Final review', '2027-01-12');
  expect(now()).toMatchObject({ place: 'Front room', state: { is: 'on_its_way' } });
  // Somebody who saw the older place hears what stands there now, and nothing of it goes in.
  const late = change(event_id, null, null, { place: 'Back room' }, { place: 'Roof' });
  expect([...late.stopped.values()]).toMatchObject([
    { is: 'changed_since', now: { fields: { place: 'Front room' } } },
  ]);
  expect(now().place).toBe('Front room');
  // A color stays here, so nothing goes out for it.
  const coloured = change(event_id, null, null, { colour_here: null }, { colour_here: 'colour-3' });
  expect(coloured.lines[0]).not.toHaveProperty('goes_out');
});

// Risk: "this and following" or its undo loses or doubles days, above all the changed ones.
test('this and following makes two series, and its undo gives back each day', async () => {
  const { find, change, undo, all } = await home_with_a_run();
  const before = all();
  expect(before).toEqual([
    '01-12T09:00 Run',
    '01-12T15:00 Review',
    '01-19T09:00 Run',
    '01-27T09:00 Run late',
    '02-02T09:00 Run',
    '02-09T09:00 Run',
    '02-16T09:00 Run',
  ]);
  const second = find('Run', '2027-01-19');
  const asked = change(second.event_id, second.day, null, { title: 'Run' }, { title: 'Walk' });
  expect([...asked.stopped.values()]).toMatchObject([
    {
      is: 'choose',
      choices: ['only_this', 'this_and_following', 'whole_series'].map((days) => ({
        words: { days },
      })),
    },
  ]);
  const { lines } = change(
    ...([second.event_id, second.day, 'this_and_following'] as const),
    { when: second.when, title: 'Run' },
    { ...at('2027-01-20', '10:00'), title: 'Walk' },
  );
  expect(all()).toEqual([
    '01-12T09:00 Run',
    '01-12T15:00 Review',
    '01-20T10:00 Walk',
    // Somebody moved this day, so it keeps its own time and its own title.
    '01-27T09:00 Run late',
    '02-03T10:00 Walk',
    '02-10T10:00 Walk',
    '02-17T10:00 Walk',
  ]);
  expect(lines.map(({ what }) => what)).toEqual(['made', 'changed']);
  expect(new Set(lines.map(({ together }) => together)).size).toBe(1);
  expect([...undo(lines).stopped]).toEqual([]);
  expect(all()).toEqual(before);

  const gone = change(second.event_id, second.day, 'this_and_following', {}, null);
  expect(all()).toEqual(['01-12T09:00 Run', '01-12T15:00 Review']);
  undo(gone.lines);
  expect(all()).toEqual(before);
  const one = change(second.event_id, second.day, 'only_this', {}, null);
  expect(all()).not.toContain('01-19T09:00 Run');
  undo(one.lines);
  expect(all()).toEqual(before);
  const whole = change(second.event_id, second.day, 'whole_series', {}, null);
  expect(all()).toEqual(['01-12T15:00 Review']);
  undo(whole.lines);
  expect(all()).toEqual(before);
});

// Risk: a screen sends the rule that it shows on one day, and the home says that it changed.
test('one day takes a new rule of its series, and a whole series moves with its changed days', async () => {
  const { find, change, all, events } = await home_with_a_run();
  const { event_id, day } = find('Run', '2027-01-19');
  const open = events.event(PERSON, { event_id, day, time_zone: 'UTC' });
  if (open.is !== 'there') throw new Error('The day is there.');
  const { rule, when } = open.event;
  const moved = change(
    event_id,
    day,
    'whole_series',
    { rule, when },
    { ...at('2027-01-20', '08:00') },
  );
  expect([...moved.stopped]).toEqual([]);
  expect(all().filter((one) => one.includes('Run'))).toEqual([
    '01-13T08:00 Run',
    '01-20T08:00 Run',
    '01-27T09:00 Run late',
    '02-03T08:00 Run',
    '02-10T08:00 Run',
    '02-17T08:00 Run',
  ]);
  const third = find('Run', '2027-01-20');
  const shorter = ['RRULE:FREQ=WEEKLY;COUNT=2'];
  const cut = change(third.event_id, third.day, 'this_and_following', { rule }, { rule: shorter });
  expect([...cut.stopped]).toEqual([]);
  expect(all().filter((one) => one.includes('Run'))).toEqual([
    '01-13T08:00 Run',
    '01-20T08:00 Run',
    '01-27T09:00 Run late',
  ]);
});

// Risk: a later change of the title takes over the declining, or a reading starts one.
test('only a change of the declining itself is the one that the home follows', async () => {
  const home = await small_home();
  const outlook = new InventedAccount([invented_calendar('office', { main: true })]);
  const away = { is: 'out_of_office', declines: 'all', message: 'Away', since: null } as const;
  outlook.put(invented_event('office', 'Away there', '2027-01-20T09:00:00Z', { kind: away }));
  home.outside.set('you@harbour.example', outlook);
  await home.connect('outlook_calendar', 'you@harbour.example');
  await home.open();
  const { events, database } = home;
  const calendar_id = events.setup(PERSON).calendars[0]!.id;
  let acts = 0;
  const write = (id: string | null, saw: ChangedFields | null, wants: ChangedFields) =>
    database.write((tx) =>
      events.write(tx, { id: `act ${++acts}`, by: BY_PERSON }, [
        {
          ...{ number: 4, writer: 'event', about: [{ kind: 'event', id, field: null }] },
          ...{ saw: saw && { days: null, fields: saw }, wants: { days: null, fields: wants } },
        },
      ]),
    );
  const followed = () =>
    database.read((sql) =>
      sql.all(
        `SELECT fields->>'title' AS title, declines_act AS act, declines_number AS number
         FROM calendar_events ORDER BY title`,
      ),
    );
  const from_outlook = { title: 'Away there', act: null, number: null };
  const made = write(null, null, {
    ...{ calendar_id, title: 'Leave', ...at('2027-02-01', '09:00'), kind: away },
  });
  const { id } = made.things[0]!;
  expect(followed()).toEqual([from_outlook, { title: 'Leave', act: 'act 1', number: 4 }]);
  write(id, { title: 'Leave' }, { title: 'On leave' });
  expect(followed()).toEqual([from_outlook, { title: 'On leave', act: 'act 1', number: 4 }]);
  write(id, { kind: away }, { kind: { ...away, message: 'Back on Monday' } });
  expect(followed()).toMatchObject([from_outlook, { act: 'act 3' }]);
  write(id, {}, { kind: { ...away, declines: 'none' } });
  expect(followed()).toMatchObject([from_outlook, { act: null, number: null }]);
});

// Risk: an event in a new account is lost, or stands twice with one shared id.
test('into another account an event goes as a new one, and both lines go back together', async () => {
  const { find, change, undo, events, outside, connect, all } = await home_with_a_run();
  outside.set('you@example.com', new InventedAccount([invented_calendar('home', { main: true })]));
  const account_id = await connect('googlecalendar', 'you@example.com');
  events.set_up(BY_PERSON, { is: 'account_on', account_id, on: true });
  await events.settled();
  const to = events.setup(PERSON).calendars.find(({ name }) => name === 'home')!.id;
  const { event_id, calendar_id } = find('Run', '2027-01-12');
  const before = all();
  const { lines } = change(event_id, null, 'whole_series', { calendar_id }, { calendar_id: to });
  expect(lines.map(({ what, together }) => [what, together !== undefined])).toEqual([
    ['made', true],
    ['deleted', true],
  ]);
  expect(all()).toEqual(before);
  expect(find('Run late', '2027-01-27')).toMatchObject({ calendar_id: to });
  expect(find('Run late', '2027-01-27').event_id).not.toBe(event_id);
  undo(lines);
  expect(all()).toEqual(before);
  expect(find('Run late', '2027-01-27')).toMatchObject({ event_id, calendar_id });
});
