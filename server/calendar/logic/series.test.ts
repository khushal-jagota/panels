/** A wrong day here is a missed or an invented meeting, and nobody gets an error. */
import { expect, test } from 'vitest';
import type { RuleLines, When } from '../../shared/calendar.ts';
import { EVENTS, SERIES_DATES, times } from '../testing/sample_events.ts';
import { cut, days_of, end_of, last_day, moved_day, nearest_day, next_day } from './series.ts';
import type { Series } from './series.ts';
import { NO_END, range_of_days } from './times.ts';

const LONDON = 'Europe/London';
const series = (when: When, rule: RuleLines, more: Partial<Series> = {}): Series => ({
  ...{ when, rule, changed: [], deleted: new Set<string>(), theirs: null },
  ...more,
});
const days = (one: Series, from: string, until: string, zone = LONDON) =>
  days_of(one, range_of_days({ from, until }, zone), zone).map(({ when }) =>
    when.is === 'times' ? when.start.at : when.first,
  );
const weekly = (first: string, rule = 'RRULE:FREQ=WEEKLY') =>
  series(times(first, '09:30', '10:00'), [rule]);

test('each series of the sample has the days that are written out there', () => {
  const all = EVENTS.filter((one) => one.series !== null);
  expect(all).toHaveLength(15);
  for (const { id, fields, series: written } of all) {
    const one = series(fields.when, fields.rule);
    const found = days_of(one, range_of_days(SERIES_DATES, LONDON), LONDON).map(({ day }) => day);
    expect([id, found]).toEqual([id, written!.days]);
  }
});

test('no date is too far away', () => {
  const old = weekly('1995-01-02');
  expect(days(old, '2060-01-01', '2060-01-13')).toEqual([
    '2060-01-05T09:30:00Z',
    '2060-01-12T09:30:00Z',
  ]);
  expect(days(old, '1995-01-01', '1995-01-10')).toHaveLength(2);
  const counted = weekly('1995-01-02', 'RRULE:FREQ=DAILY;COUNT=30000');
  expect(days(counted, '2060-07-01', '2060-07-04')).toHaveLength(3);
});

test('a day keeps its clock time, its length and its place at midnight over a change of the clock', () => {
  const night = series(times('2027-03-26', '23:00', '01:00', { until: '2027-03-27' }), [
    'RRULE:FREQ=DAILY',
  ]);
  const found = days_of(
    night,
    range_of_days({ from: '2027-03-27', until: '2027-03-29' }, LONDON),
    LONDON,
  );
  expect(found.map(({ when }) => when.is === 'times' && [when.start.at, when.end.at])).toEqual([
    ['2027-03-26T23:00:00Z', '2027-03-27T01:00:00Z'],
    ['2027-03-27T23:00:00Z', '2027-03-28T01:00:00Z'],
    ['2027-03-28T22:00:00Z', '2027-03-29T00:00:00Z'],
  ]);
  const whole: When = { is: 'whole_days', first: '2027-01-04', until: '2027-01-06' };
  const two_days = series(whole, ['RRULE:FREQ=WEEKLY;UNTIL=20270118']);
  for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', LONDON]) {
    expect(days(two_days, '2027-01-12', '2027-01-13', zone)).toEqual(['2027-01-11']);
    expect(days(two_days, '2027-01-13', '2027-02-13', zone)).toEqual(['2027-01-18']);
  }
});

test('the lists of a rule add and take away days, in each form that services write', () => {
  const one = series(times('2027-01-04', '09:30', '10:00'), [
    'RRULE:FREQ=WEEKLY;UNTIL=20270201',
    'RDATE;TZID=Europe/London:20270106T140000',
    'EXDATE;TZID=Europe/London:20270111T093000',
    'EXDATE:20270118T093000Z',
  ]);
  const all = [
    '2027-01-04T09:30:00Z',
    '2027-01-06T14:00:00Z',
    '2027-01-25T09:30:00Z',
    '2027-02-01T09:30:00Z',
  ];
  expect(days(one, '2027-01-01', '2027-04-01')).toEqual(all);
  expect(end_of(one)).toBe('2027-02-01T10:00:00Z');
  expect(end_of(weekly('2027-01-04'))).toBe(NO_END);
  expect(next_day(one, '2027-01-07T00:00:00Z', LONDON)?.day).toBe(all[2]);
  expect(last_day(one, '2030-01-01T00:00:00Z', LONDON)?.day).toBe(all[3]);
  expect(last_day(one, '2027-01-20T00:00:00Z', LONDON)?.day).toBe(all[1]);
});

test('a moved day stands where it is now, and keeps its name', () => {
  const moved = { day: '2027-01-11T09:30:00Z', when: times('2027-02-10', '12:00', '13:00') };
  const one = {
    ...weekly('2027-01-04'),
    changed: [moved],
    deleted: new Set(['2027-01-18T09:30:00Z']),
  };
  expect(days(one, '2027-01-04', '2027-01-26')).toEqual([
    '2027-01-04T09:30:00Z',
    '2027-01-25T09:30:00Z',
  ]);
  expect(nearest_day(one, '2027-02-10T12:30:00Z', LONDON)).toEqual(moved);
  expect(next_day(one, '2027-02-10T12:30:00Z', LONDON)).toEqual(moved);
  expect(next_day(one, '2027-01-05T00:00:00Z', LONDON)?.day).toBe('2027-01-25T09:30:00Z');
});

test('the days of the service win inside their dates', () => {
  const theirs = {
    dates: { from: '2027-01-01', until: '2027-02-01' },
    days: [{ day: '2027-01-12T09:30:00Z', when: times('2027-01-12', '09:30', '10:00') }],
  };
  expect(days({ ...weekly('2027-01-04'), theirs }, '2027-01-02', '2027-02-09')).toEqual([
    '2027-01-12T09:30:00Z',
    '2027-02-01T09:30:00Z',
    '2027-02-08T09:30:00Z',
  ]);
});

test('a cut gives each day to one of the two series', () => {
  const rules: RuleLines[] = [
    ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=12'],
    ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270401T000000Z'],
    ['RRULE:FREQ=DAILY', 'EXDATE;TZID=Europe/London:20270105T093000,20270210T093000'],
  ];
  for (const rule of rules) {
    const first = times('2027-01-04', '09:30', '10:00');
    const all = days(series(first, rule), '2027-01-01', '2027-06-01');
    const at = all[5]!;
    const { before, after } = cut({ when: first, rule }, at);
    const second = {
      ...first,
      start: { at, time_zone: LONDON },
      end: { at: at.replace('09:30', '10:00'), time_zone: LONDON },
    } as When;
    expect(days(series(first, before!), '2027-01-01', '2027-06-01')).toEqual(all.slice(0, 5));
    expect(days(series(second, after), '2027-01-01', '2027-06-01')).toEqual(all.slice(5));
    expect(cut({ when: first, rule }, all[0]!).before).toBeNull();
  }
});

test('the name of a day moves with its series, also over a change of the clock', () => {
  const from = times('2027-01-04', '09:30', '10:00');
  const to = times('2027-01-05', '11:00', '12:00');
  expect(moved_day('2027-03-29T08:30:00Z', from, to)).toBe('2027-03-30T10:00:00Z');
});

test('a rule that fits no day ends soon', () => {
  const never = weekly('2027-01-04', 'RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30');
  const started = performance.now();
  try {
    days(never, '2027-01-01', '2028-01-01');
    next_day(never, '2027-01-01T00:00:00Z', LONDON);
  } catch {
    // The reading leaves such an event out.
  }
  expect(performance.now() - started).toBeLessThan(2000);
});
