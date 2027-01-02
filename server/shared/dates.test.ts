/** Distinct risk: typed words save a date or a time that the person did not mean. No screen can
 * catch it, because the words look right. */
import { expect, test } from 'vitest';
import { momentIn, readDate, sayDate, startOfWeek, type Wanted } from './dates.ts';

/** A Tuesday. */
const NOW = { day: '2027-01-12', time: '10:20' };
function read(
  words: string,
  wanted: Wanted,
  first_day: 'monday' | 'sunday' = 'monday',
  now = NOW,
): string | null {
  const found = readDate(words, now, wanted, first_day);
  if (!found) return null;
  const say = (moment: { day: string; time: string | null }) =>
    `${moment.day}${moment.time === null ? '' : ` ${moment.time}`}`;
  return [
    `${say(found)}${found.until ? ` to ${say(found.until)}` : ''}`,
    ...(found.rest ? [found.rest] : []),
    ...(found.guessed ? [`guessed ${found.guessed}`] : []),
  ].join(' | ');
}

const DAYS: [string, string | null][] = [
  ['friday', '2027-01-15'],
  ['next friday', '2027-01-22'],
  ['3 may', '2027-05-03'],
  ['may 3rd, 2028', '2028-05-03'],
  ['friday 3 may', '2027-05-03'],
  ['in two weeks', '2027-01-26'],
  ['friday in two weeks', '2027-01-29'],
  ['3/5', '2027-05-03'],
  ['3.5.28', '2028-05-03'],
  ['2027-03-04', '2027-03-04'],
  ['20 december', '2026-12-20'],
  ['the 14th', '2027-01-14'],
  ['friday the 13th', '2027-08-13'],
  ['29 feb', '2028-02-29'],
  ['29 february 2028', '2028-02-29'],
  ['3 may 28', '2028-05-03'],
  ['3 may to 5 may', '2027-05-03 | to 5 may'],
  ['may', '2027-05-01'],
  ['I may call', null],
  ['Buy sun cream', null],
  ['release 2.1', null],
  ['friday at 1', '2027-01-15 | at 1'],
  ['april 2027', '2027-04-01'],
];
const MOMENTS: [string, string | null][] = [
  ['lunch with Sam Friday at 1', '2027-01-15 13:00 | lunch with Sam'],
  ['friday at 1:30', '2027-01-15 13:30'],
  ['friday at 01:30', '2027-01-15 01:30'],
  ['tuesday at 9', '2027-01-19 09:00'],
  ['call Ana at 9', '2027-01-13 09:00 | call Ana | guessed day'],
  ['call Ana tomorrow morning', '2027-01-13 09:00 | call Ana | guessed time'],
  ['friday evening at 7', '2027-01-15 19:00'],
  ['in 2 hours', '2027-01-12 12:20'],
  ["Prepare Friday's talk tomorrow", "2027-01-13 | Prepare Friday's talk"],
  ['Review the March report on Friday', '2027-01-15 | Review the March report'],
  ['buy 3/4 cup flour tomorrow', '2027-01-13 | buy 3/4 cup flour'],
  ['chapters 9-10', null],
  ['28 March 2:30', '2027-03-28 14:30'],
];
const SPANS: [string, string | null][] = [
  ['standup friday 9-9:15', '2027-01-15 09:00 to 2027-01-15 09:15 | standup'],
  ['lunch friday 1-2pm', '2027-01-15 13:00 to 2027-01-15 14:00 | lunch'],
  ['party friday 22:00-2:00', '2027-01-15 22:00 to 2027-01-16 02:00 | party'],
  ['lunch friday at 1 for 2 hours', '2027-01-15 13:00 to 2027-01-15 15:00 | lunch'],
  ['holiday 3-5 may', '2027-05-03 to 2027-05-05 | holiday'],
  ['trade fair monday to wednesday', '2027-01-18 to 2027-01-20 | trade fair'],
  ['out until friday', '2027-01-12 to 2027-01-15 | out'],
  ['april 2027 - may 2027', '2027-04-01 to 2027-05-01'],
];
/** No part of one counts, in any place. */
const IMPOSSIBLE = [
  '31 April 2027',
  '29 February 2027',
  'April 31, 2027',
  '31 june',
  'friday 31 june',
  '31/4/2027',
  '2027-02-29',
  '31/4 at 3',
  '31 april at 3',
  '29-31 april',
  '30 april to 31 april',
  '3 may 2',
  '3 - May 2027',
  '31 , April 2027',
  '31st, April 2027',
];
test.each([
  ...DAYS.map(([words, expected]) => ['day', words, expected] as const),
  ...MOMENTS.map(([words, expected]) => ['moment', words, expected] as const),
  ...SPANS.map(([words, expected]) => ['span', words, expected] as const),
  ...IMPOSSIBLE.flatMap((words) =>
    (['day', 'moment', 'span'] as const).map((wanted) => [wanted, words, null] as const),
  ),
])('a %s, with any spaces: %s', (wanted, words, expected) => {
  const forms = [words, ...['  ', '\t', '\u00a0'].map((space) => words.replaceAll(' ', space))];
  for (const form of [...forms, `  ${words}  `]) expect(read(form, wanted), form).toBe(expected);
});

test.each([
  ['2027-01-03', '31/12', '2026-12-31'],
  ['2027-01-03', '4 november', '2026-11-04'],
  ['2027-01-03', '3 november', '2027-11-03'],
  ['2027-12-31', '1 january', '2028-01-01'],
  ['2027-03-02', '1 january', '2027-01-01'],
  ['2027-03-03', '1 january', '2028-01-01'],
])('without a year, on %s: %s', (day, words, expected) => {
  expect(read(words, 'day', 'monday', { day, time: '10:20' })).toBe(expected);
});

test('an end without a year comes after its start', () => {
  const now = { day: '2027-03-01', time: '10:20' };
  expect(read('28 dec to 3 jan', 'span', 'monday', now)).toBe('2027-12-28 to 2028-01-03');
});

test('the next week starts on the day that the person chose', () => {
  expect(read('next sunday', 'day')).toBe('2027-01-24');
  expect(read('next sunday', 'day', 'sunday')).toBe('2027-01-17');
});

test('words for a date follow the settings', () => {
  const late = { day: '2028-01-15', time: '13:30' };
  expect(sayDate(late, NOW.day, 24)).toBe('Saturday 15 January 2028, 13:30');
  expect(sayDate({ day: NOW.day, time: '13:00' }, NOW.day, 12, 'short')).toBe('Tue 12 Jan, 1 PM');
  expect([startOfWeek('2027-01-17', 'monday'), startOfWeek('2027-01-17', 'sunday')]).toEqual([
    '2027-01-11',
    '2027-01-17',
  ]);
  const midnight = new Date('2027-01-12T23:30:00Z');
  expect(momentIn('Europe/Berlin', midnight)).toEqual({ day: '2027-01-13', time: '00:30' });
});
