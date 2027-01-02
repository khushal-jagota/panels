/** Later parts are tested against this sample, so a wrong day in it makes a right part look wrong. */
import { expect, test } from 'vitest';
import type { DayRange, DaysQuestion } from '../../shared/calendar.ts';
import { ALL_WRONG, SampleHome, TIME_ZONE } from './sample.ts';
import { service_days, service_found } from './sample_service.ts';

const home = new SampleHome();
const shown = (from: string, until: string, more: Partial<DaysQuestion> = {}, of = home) =>
  of
    .days({ dates: { from, until }, time_zone: TIME_ZONE, calendar_ids: null, ...more })
    .events.map(({ title, when, on_screen }) =>
      when.is === 'times' ? `${on_screen!.start} ${title}` : `${when.first} ${title}`,
    );

test('a series keeps its clock time over the change of the clock, and its changed days', () => {
  const sunday = service_days('call-dad');
  expect(sunday.get('2027-03-21T17:30:00Z')).toMatchObject({
    start: { at: '2027-03-21T17:30:00Z' },
  });
  expect(sunday.get('2027-03-28T16:30:00Z')).toMatchObject({ end: { at: '2027-03-28T17:00:00Z' } });

  // The day of 9 February stands on the 10th, and the one of the 11th is deleted.
  const climbing = { calendar_ids: ['personal'], words: 'climbing' };
  expect(shown('2027-02-08', '2027-02-15', climbing)).toEqual(['2027-02-10T18:00 Climbing']);
  // The day of February is known by its name there, and stands in March.
  const pictures = { calendar_ids: ['team'], words: 'month in' };
  expect(shown('2027-02-01', '2027-03-01', pictures)).toEqual([]);
  expect(shown('2027-03-01', '2027-03-08', pictures)).toEqual([
    '2027-03-02T15:00 Month in pictures',
  ]);
  const moved = { event_id: 'month-pictures', day: '2027-02-25T15:00:00Z', time_zone: TIME_ZONE };
  expect(home.event(moved)).toMatchObject({ is: 'there', event: { day: moved.day } });
  // A split series has each Monday once.
  expect(shown('2027-02-22', '2027-03-08', { words: 'invoice hour' })).toEqual([
    '2027-02-22T09:00 Invoice hour',
    '2027-03-01T10:00 Invoice hour',
  ]);
});

test('the day of the design has the events of the design', () => {
  expect(shown('2027-01-12', '2027-01-13')).toEqual([
    '2027-01-11 Studio',
    '2027-01-12T09:30 Standup',
    '2027-01-12T11:00 Website review',
    '2027-01-12T13:00 Call the printer',
    '2027-01-12T14:00 Sample albums',
    '2027-01-12T14:30 Walk through Orchard House',
    '2027-01-12T18:00 Climbing',
  ]);
});

test('what comes next leaves out what is over, and a series then gives its next day', () => {
  expect(shown('2027-01-12', '2027-01-13', { at_most: 2 })).toContain('2027-01-12T09:30 Standup');
  const next = { not_over: true, at_most: 3 };
  expect(shown('2027-01-12', '2027-01-13', next)).toEqual([
    '2027-01-11 Studio',
    '2027-01-12T11:00 Website review',
    '2027-01-12T13:00 Call the printer',
  ]);
  expect(shown('', '', { ...next, dates: null, words: 'standup' })).toEqual([
    '2027-01-13T09:30 Standup',
  ]);
});

test('a first import says which dates are missing', () => {
  const dates: DayRange = { from: '2027-01-18', until: '2027-01-25' };
  const question = { dates, time_zone: TIME_ZONE, calendar_ids: ['personal', 'work'] };
  const { events, not_read } = new SampleHome(ALL_WRONG).days(question);
  expect(not_read).toEqual([{ calendar_id: 'personal', from: '2027-01-20', until: '2027-01-25' }]);
  expect(events.map(({ title }) => title)).not.toContain('Flight home');
});

test('a service tells of each changed day, in both of the two ways', () => {
  const kinds = (calendar_id: string) => service_found(calendar_id).map(({ is }) => is);
  expect(kinds('personal').filter((is) => is === 'deleted')).toHaveLength(1);
  const [series] = service_found('house').filter((one) => one.is === 'series_with_days');
  expect(series).toMatchObject({ changed: [{ outside: { day: '2027-02-19T16:30:00Z' } }] });
  expect(series).toMatchObject({ deleted: ['2027-03-05T16:30:00Z'] });
});
