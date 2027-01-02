/** The copy at home against an invented service. No test here speaks to Google or Outlook. */
import { afterEach, expect, test, vi } from 'vitest';
import type { DaysQuestion, EventOnDay, FreeTimesQuestion } from '../shared/calendar.ts';
import { PERSON, sample_home } from './testing/home.ts';
import { SampleHome, TIME_ZONE } from './testing/sample.ts';
import { CALENDARS, EVENTS, TODAY } from './testing/sample_events.ts';

afterEach(() => void vi.useRealTimers());

/** Our ids are random, so each answer is compared with the ids of the sample in it. */
const named = (answer: unknown, ids: ReadonlyMap<string, string>): any =>
  JSON.parse(JSON.stringify(answer), (_, value) =>
    typeof value === 'string' ? (ids.get(value) ?? value) : value,
  );
const sorted = (events: readonly EventOnDay[]) =>
  events.toSorted((a, b) => `${a.event_id} ${a.day}`.localeCompare(`${b.event_id} ${b.day}`));

// Risk: the screens were built on the sample, and a real home gives them another answer.
test('a home that read the sample answers as the sample does', async () => {
  const sample = new SampleHome();
  const { events, ids } = await sample_home();
  const our_id = new Map([...ids].map(([ours, theirs]) => [theirs, ours]));
  const from_services = CALENDARS.filter(({ account_id }) => account_id !== 'agents');
  const all = from_services.map(({ id }) => id);

  const setup = named(events.setup(PERSON), ids);
  const in_sample = sample.setup();
  expect(setup.accounts).toEqual(
    in_sample.accounts
      .filter(({ id }) => id !== 'agents')
      .map((one) => ({ ...one, person: PERSON })),
  );
  const without_colours = (one: object) => ({ ...one, colour: '', usual_colour: '', shown: null });
  expect(setup.calendars.map(without_colours)).toEqual(
    in_sample.calendars.filter(({ id }) => all.includes(id)).map(without_colours),
  );

  const questions: Partial<DaysQuestion>[] = [
    { dates: { from: '2026-10-19', until: '2027-04-30' } },
    { dates: { from: '2027-02-08', until: '2027-02-15' }, time_zone: 'America/New_York' },
    { dates: null },
    { dates: null, not_over: true },
    { dates: null, guest: 'ana@northlight.example', not_over: true },
    { dates: null, organizer: 'mara@harbour.example' },
    { dates: { from: TODAY, until: '2027-02-01' }, my_answer: 'waiting' },
  ];
  for (const some of questions) {
    const question = { dates: null, time_zone: TIME_ZONE, ...some };
    const ours = events.days(PERSON, {
      ...question,
      calendar_ids: all.map((id) => our_id.get(id)!),
    });
    const theirs = sample.days({ ...question, calendar_ids: all });
    const colourless = ({ colour_here: _, ...one }: EventOnDay) => one;
    expect(sorted(named(ours.events, ids)).map(colourless), JSON.stringify(some)).toEqual(
      sorted(theirs.events).map(colourless),
    );
    expect(ours).toMatchObject({ not_read: [], more: false });
  }
  const next = { dates: null, time_zone: TIME_ZONE, not_over: true, at_most: 5 };
  const few = events.days(PERSON, { ...next, calendar_ids: all.map((id) => our_id.get(id)!) });
  expect(named(few, ids)).toMatchObject({
    events: sample
      .days({ ...next, calendar_ids: all })
      .events.map(({ event_id }) => ({ event_id })),
    more: true,
  });

  for (const { id, calendar_id, series, day_alone } of EVENTS) {
    if (!all.includes(calendar_id)) continue;
    for (const day of [null, day_alone, ...(series?.changed.keys() ?? []), series?.days.at(-1)]) {
      if (day === undefined) continue;
      const question = { day, time_zone: TIME_ZONE };
      const ours = named(events.event(PERSON, { ...question, event_id: our_id.get(id)! }), ids);
      const theirs = sample.event({ ...question, event_id: id });
      if (theirs.is !== 'there') throw new Error(`The sample has no ${id}.`);
      const { colour_here: _, ...wanted } = theirs.event;
      expect(ours.event, `${id} ${day}`).toMatchObject(wanted);
    }
  }

  const free: FreeTimesQuestion = {
    contact_addresses: ['ana@northlight.example', 'tom@northlight.example'],
    dates: { from: '2027-01-12', until: '2027-01-20' },
    time_zone: TIME_ZONE,
    minutes: 30,
    working_hours: { weekdays: [1, 2, 3, 4, 5], from: '09:00', until: '18:00' },
  };
  expect(await events.free_times(PERSON, free)).toEqual(sample.free_times(free));
});
