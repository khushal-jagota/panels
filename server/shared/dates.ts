/**
 * Days and times as a person means them, and the one reader of typed dates. `docs/dates.md`
 * explains it. Home and screens both use this file, so it imports nothing.
 */

/** A calendar day: `2027-01-15`. */
export type Day = string;
/** A time on the wall clock: `13:00`. */
export type Time = string;
export interface Moment {
  readonly day: Day;
  /** Null: the whole day. */
  readonly time: Time | null;
}
export interface DateSettings {
  readonly first_day: 'monday' | 'sunday';
  readonly hours: 12 | 24;
  /** An IANA name such as `Europe/Berlin`. Null until this person chose one. */
  readonly time_zone: string | null;
}
export interface SavedDateSettings extends DateSettings {
  /** The zone of the device that this person used last. Null until one told it. */
  readonly device_time_zone: string | null;
}
export const FIRST_DATE_SETTINGS: DateSettings = {
  first_day: 'monday',
  hours: 24,
  time_zone: null,
};

// ---- Days -----------------------------------------------------------------------------------

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_MS = 86_400_000;

/** Inside this file a day is its number since 1 January 1970. */
const number_of = (day: Day): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const day_of = (number: number): Day => new Date(number * DAY_MS).toISOString().slice(0, 10);
function parts(number: number): { y: number; m: number; d: number; w: number } {
  const date = new Date(number * DAY_MS);
  return {
    y: date.getUTCFullYear(),
    m: date.getUTCMonth() + 1,
    d: date.getUTCDate(),
    w: date.getUTCDay(),
  };
}
/** Null for a day that no calendar has, such as 31 June. */
function real(y: number, m: number, d: number): number | null {
  const number = Date.UTC(y, m - 1, d) / DAY_MS;
  const made = parts(number);
  return made.y === y && made.m === m && made.d === d ? number : null;
}
function add_months(number: number, by: number): number {
  const { y, m, d } = parts(number);
  const last = new Date(Date.UTC(y, m + by, 0)).getUTCDate();
  return Date.UTC(y, m - 1 + by, Math.min(d, last)) / DAY_MS;
}

const first_weekday = (first: DateSettings['first_day']): number => (first === 'monday' ? 1 : 0);

export const addDays = (day: Day, by: number): Day => day_of(number_of(day) + by);
/** The same day of another month, or its last day if that month is shorter. */
export const addMonths = (day: Day, by: number): Day => day_of(add_months(number_of(day), by));
export const startOfMonth = (day: Day): Day => `${day.slice(0, 8)}01`;
export function startOfWeek(day: Day, first: DateSettings['first_day']): Day {
  const number = number_of(day);
  return day_of(number - ((parts(number).w - first_weekday(first) + 7) % 7));
}
/** The day and time at this instant in a time zone. */
export function momentIn(time_zone: string, at: Date = new Date()): { day: Day; time: Time } {
  const text = at.toLocaleString('sv-SE', { timeZone: time_zone });
  return { day: text.slice(0, 10), time: text.slice(11, 16) };
}

// ---- Words for a person ---------------------------------------------------------------------

export const weekdayNames = (first: DateSettings['first_day']): readonly string[] =>
  first === 'monday' ? [...WEEKDAYS.slice(1), WEEKDAYS[0]!] : WEEKDAYS;
export const monthName = (day: Day): string => MONTHS[Number(day.slice(5, 7)) - 1]!;

export function sayTime(time: Time, hours: DateSettings['hours']): string {
  if (hours === 24) return time;
  const h = Number(time.slice(0, 2));
  const minutes = time.slice(3);
  return `${h % 12 || 12}${minutes === '00' ? '' : `:${minutes}`} ${h < 12 ? 'AM' : 'PM'}`;
}
/** "Friday 15 January, 13:00". The year stands there only if it is not the year of `today`. */
export function sayDate(
  { day, time }: Moment,
  today: Day,
  hours: DateSettings['hours'],
  length: 'long' | 'short' = 'long',
): string {
  const { y, m, d, w } = parts(number_of(day));
  const cut = (name: string) => (length === 'short' ? name.slice(0, 3) : name);
  const year = y === Number(today.slice(0, 4)) ? '' : ` ${y}`;
  const clock = time === null ? '' : `, ${sayTime(time, hours)}`;
  return `${cut(WEEKDAYS[w]!)} ${d} ${cut(MONTHS[m - 1]!)}${year}${clock}`;
}

// ---- The reader -----------------------------------------------------------------------------

export interface ReadDate extends Moment {
  /** The end, if the words give one. Without a time it is the last day. */
  readonly until: Moment | null;
  /** All other words: "lunch with Sam". */
  readonly rest: string;
  /** What the words leave open and the reader chose. */
  readonly guessed: 'day' | 'time' | null;
}
/** What the place can take. The reader leaves words for anything else in `rest`. */
export type Wanted = 'day' | 'moment' | 'span';

const any = (names: readonly string[]): string => names.join('|');
const MONTH = `(${any(MONTHS.map((name) => (name === 'May' ? name : name === 'September' ? 'Sept?(?:ember)?' : `${name.slice(0, 3)}(?:${name.slice(3)})?`)))})`;
const WEEKDAY =
  '(Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:s|nesday)?|Thu(?:rs?(?:day)?)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)';
const COUNTS = [
  ...['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'],
  ...['eleven', 'twelve'],
];
const COUNT = `(\\d{1,3}|an?|${any(COUNTS.slice(1))})`;
/** "3 may 2" is a year that is not finished, so it must not become 3 May of this year. */
const YEAR = '(\\d{4}|\\d{1,3}(?=\\s*(?:$|[,;!?])))';
const TH = '(?:st|nd|rd|th)';
/** A number that is no year, with only spaces or signs after it. */
const DAY_BEFORE = new RegExp(`(?<!\\d)\\d{1,3}${TH}?[^\\p{L}\\p{N}]*$`, 'iu');
const PART = '(morning|afternoon|evening|night)';
const PART_TIMES: Readonly<Record<string, number>> = {
  morning: 9 * 60,
  afternoon: 14 * 60,
  evening: 19 * 60,
  night: 20 * 60,
};
const CLOCK =
  '(?:half past \\d{1,2}|quarter (?:past|to) \\d{1,2}|noon|midday|midnight|\\d{1,2}(?:[:.h]\\d{2}|h)?(?:\\s?(?:[ap]\\.?m\\b\\.?|[ap]\\b))?)';
/** A time that is clear without "at": 13:00, 1pm, noon. */
const CLEAR_CLOCK =
  '(?:half past \\d{1,2}|quarter (?:past|to) \\d{1,2}|noon|midday|midnight|\\d{1,2}:\\d{2}(?:\\s?[ap]\\.?m\\b\\.?)?|\\d{1,2}(?:\\.\\d{2})?\\s?[ap]\\.?m\\b\\.?)';
const NO_MORE = '(?![\\w:/]|[.,-]\\d)';
const STOP = '(?=\\s*(?:$|[,;!?]))';
const BEFORE_TIME = `(?=\\s*(?:,\\s*)?(?:at |@|from |${CLEAR_CLOCK}))`;

const count_of = (word: string): number =>
  /^an?$/i.test(word) ? 1 : /^\d/.test(word) ? Number(word) : COUNTS.indexOf(word.toLowerCase());
const month_of = (name: string): number =>
  MONTHS.findIndex((one) => one.slice(0, 3).toLowerCase() === name.slice(0, 3).toLowerCase()) + 1;
const weekday_of = (name: string): number =>
  WEEKDAYS.findIndex((one) => one.slice(0, 3).toLowerCase() === name.slice(0, 3).toLowerCase());
function shifted(today: number, count: number, unit: string): number {
  const name = unit.toLowerCase();
  if (name.startsWith('d')) return today + count;
  if (name.startsWith('w')) return today + 7 * count;
  if (name.startsWith('f')) return today + 14 * count;
  return add_months(today, name.startsWith('m') ? count : 12 * count);
}
/** This weekday in the week that is so many weeks away. */
function in_week(today: number, weeks: number, w: number, first: number): number {
  return today - ((parts(today).w - first + 7) % 7) + 7 * weeks + ((w - first + 7) % 7);
}
/** Without a year it is the next one that comes, or the past one if it was in the last 60 days. */
function without_year(today: number, m: number, d: number): number | null {
  const { y } = parts(today);
  for (let year = y - 1; year <= y + 8; year += 1) {
    const day = real(year, m, d);
    if (day !== null && day >= today - 60) return day;
  }
  return null;
}
function in_year(today: number, m: number, d: number, year: string | undefined): number | null {
  if (!year) return without_year(today, m, d);
  if (year.length === 2) return real(2000 + Number(year), m, d);
  return year.length === 4 ? real(Number(year), m, d) : null;
}
function next_day_of_month(today: number, d: number, w?: number): number | null {
  const { y, m } = parts(today);
  for (let by = 0; by < 15; by += 1) {
    const first = new Date(Date.UTC(y, m - 1 + by, 1));
    const day = real(first.getUTCFullYear(), first.getUTCMonth() + 1, d);
    if (day !== null && day >= today && (w === undefined || parts(day).w === w)) return day;
  }
  return null;
}

type Found = RegExpExecArray;
interface Form {
  readonly words: RegExp;
  /** `first` is the weekday on which a week starts. */
  readonly day: (found: Found, today: number, first: number) => number | null;
  /** Counts only if the whole text is a date, such as "may" or "14". */
  readonly alone?: true;
  /** "friday" is a week later if its time is over. */
  readonly weekly?: true;
  readonly part?: (found: Found) => string | undefined;
}
const form = (words: string, day: Form['day'], more: Omit<Form, 'words' | 'day'> = {}): Form => ({
  words: new RegExp(more.alone ? `^(?:${words})$` : `(?<![\\w/.:-])(?:${words})${NO_MORE}`, 'gi'),
  day,
  ...more,
});
/** For one place in the words the first form that fits counts, so the longer forms stand first. */
const FORMS: readonly Form[] = [
  form('(?:the )?day after tomorrow', (_, today) => today + 2),
  form('(?:the )?day before yesterday', (_, today) => today - 2),
  form('today', (_, today) => today),
  form('tonight', (_, today) => today, { part: () => 'night' }),
  form(`this ${PART}`, (_, today) => today, { part: (found) => found[1] }),
  form('tomorrow|tmrw?', (_, today) => today + 1),
  form('tom|tomo', (_, today) => today + 1, { alone: true }),
  form('yesterday', (_, today) => today - 1),
  form(`${WEEKDAY},? in ${COUNT} weeks?`, ([, name, count], today, first) =>
    in_week(today, count_of(count!), weekday_of(name!), first),
  ),
  ...[`${WEEKDAY},? (?:of )?next week`, `next week,? (?:on )?${WEEKDAY}`, `next ${WEEKDAY}`].map(
    (words) => form(words, ([, name], today, first) => in_week(today, 1, weekday_of(name!), first)),
  ),
  form(
    `in ${COUNT} (days?|weeks?|fortnights?|months?|years?)(?:['’]s?)?(?: time)?`,
    ([, count, unit], today) => shifted(today, count_of(count!), unit!),
  ),
  form(`${COUNT} (days?|weeks?|months?|years?) ago`, ([, count, unit], today) =>
    shifted(today, -count_of(count!), unit!),
  ),
  form('(next|last) (week|month|year)', ([, which, unit], today) =>
    shifted(today, which!.toLowerCase() === 'next' ? 1 : -1, unit!),
  ),
  form('(\\d{4})-(\\d{1,2})-(\\d{1,2})', ([, y, m, d]) => real(Number(y), Number(m), Number(d))),
  form(
    `(?:${WEEKDAY},? )?(?:the )?(\\d{1,2})${TH}?\\.?(?: of)? ?${MONTH}\\.?(?:,? ${YEAR})?`,
    ([, , d, month, year], today) => in_year(today, month_of(month!), Number(d), year),
  ),
  form(
    `(?:${WEEKDAY},? )?${MONTH}\\.? (?:the )?(\\d{1,2})${TH}?(?!\\s?[ap]\\.?m\\b)(?:,? ${YEAR})?`,
    ([, , month, d, year], today) => in_year(today, month_of(month!), Number(d), year),
  ),
  // "31, April 2027" means a day, so its month alone must not count. "April 2027 - May 2027" is fine.
  form(`${MONTH} (\\d{4})`, ({ 1: month, 2: year, index, input }) =>
    DAY_BEFORE.test(input.slice(0, index)) ? null : real(Number(year), month_of(month!), 1),
  ),
  form(MONTH, ([, month], today) => in_year(today, month_of(month!), 1, undefined), {
    alone: true,
  }),
  form(
    `(?:${WEEKDAY},? )?(\\d{1,2})([/.-])(\\d{1,2})\\3(\\d{4}|\\d{2})`,
    ([, , d, , m, year], today) => in_year(today, Number(m), Number(d), year),
  ),
  // Without a year these can also be a fraction or a version, such as "3/4 cup" or "release 2.1".
  ...[
    `(?:${WEEKDAY},? )(\\d{1,2})[/.](\\d{1,2})\\.?`,
    `()(\\d{1,2})\\.(\\d{1,2})\\.`,
    `(?<=\\b(?:on|by|due) )()(\\d{1,2})[/.](\\d{1,2})`,
    `()(\\d{1,2})[/.](\\d{1,2})${BEFORE_TIME}`,
    `()(\\d{1,2})/(\\d{1,2})${STOP}`,
  ].map((words) => form(words, ([, , d, m], today) => without_year(today, Number(m), Number(d)))),
  form('(\\d{1,2})[/.](\\d{1,2})', ([, d, m], today) => without_year(today, Number(m), Number(d)), {
    alone: true,
  }),
  form(
    `${WEEKDAY},? (?:the )?(\\d{1,2})(?:${TH}|${STOP})`,
    ([, name, d], today) =>
      next_day_of_month(today, Number(d), weekday_of(name!)) ?? next_day_of_month(today, Number(d)),
  ),
  form(`(?<=\\b(?:on|by|due) )the (\\d{1,2})${TH}`, ([, d], today) =>
    next_day_of_month(today, Number(d)),
  ),
  form(`(?:the )?(\\d{1,2})${TH}?`, ([, d], today) => next_day_of_month(today, Number(d)), {
    alone: true,
  }),
  form(`last ${WEEKDAY}`, ([, name], today) => {
    return today - ((parts(today).w - weekday_of(name!) + 6) % 7) - 1;
  }),
  // "sat" and "sun" are also words, such as in "sun cream".
  ...[
    '(?:(?:this|coming) )?(Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:s|nesday)?|Thu(?:rs?(?:day)?)?|Fri(?:day)?|Saturday|Sunday)',
    '(?:this|coming) (Sat|Sun)',
    '(?<=\\bon )(Sat|Sun)',
    `(Sat|Sun)(?:${STOP}|${BEFORE_TIME}|(?= ${PART}))`,
  ].map((words) =>
    form(
      `${words}(?!['’]s)`,
      ([, name], today) => today + ((weekday_of(name!) - parts(today).w + 7) % 7),
      { weekly: true },
    ),
  ),
];

interface Said {
  readonly from: number;
  readonly to: number;
  readonly day: number;
  readonly weekly: boolean;
  readonly part: string | undefined;
}
/** Each date in the words, in their order. Null if one is no real day, such as 31 April. */
function days_in(words: string, today: number, first: number): Said[] | null {
  const all: Said[] = [];
  for (const { words: pattern, day, weekly, part } of FORMS)
    for (const found of words.matchAll(pattern)) {
      const from = found.index;
      const to = from + found[0].length;
      if (all.some((other) => from < other.to && other.from < to)) continue;
      const number = day(found, today, first);
      // A shorter form must not read a part of it: "31 April 2027" holds "April 2027".
      if (number === null) return null;
      all.push({ from, to, day: number, weekly: weekly ?? false, part: part?.(found) });
    }
  return all.sort((a, b) => a.from - b.from);
}

interface Clock {
  readonly minutes: number;
  /** False for "at 1", which can be night or afternoon. */
  readonly sure: boolean;
}
function read_clock(words: string): Clock | null {
  const text = words.trim().toLowerCase();
  if (text === 'noon' || text === 'midday') return { minutes: 720, sure: true };
  if (text === 'midnight') return { minutes: 0, sure: true };
  const spoken = /^(half past|quarter past|quarter to) (\d{1,2})$/.exec(text);
  if (spoken) {
    const hour = Number(spoken[2]);
    if (hour > 23) return null;
    const by = spoken[1] === 'half past' ? 30 : spoken[1] === 'quarter past' ? 15 : -15;
    return { minutes: (afternoon(hour) * 60 + by + 1440) % 1440, sure: hour > 12 };
  }
  const found = /^(\d{1,2})(?:[:.h](\d{2})|h)?\s?([ap])?[.m]*$/.exec(text);
  if (!found) return null;
  const hour = Number(found[1]);
  const minutes = Number(found[2] ?? 0);
  if (hour > 23 || minutes > 59) return null;
  if (found[3]) {
    if (hour === 0 || hour > 12) return null;
    return { minutes: ((hour % 12) + (found[3] === 'p' ? 12 : 0)) * 60 + minutes, sure: true };
  }
  const sure = hour === 0 || hour > 12 || found[1]!.startsWith('0');
  return { minutes: (sure ? hour : afternoon(hour)) * 60 + minutes, sure };
}
/** "at 1" is 13:00 and "at 7" is 07:00. */
const afternoon = (hour: number): number => (hour > 0 && hour < 7 ? hour + 12 : hour);

interface Times {
  readonly from: number;
  readonly to: number;
  readonly start: Clock;
  /** Minutes after the start of the same day, so more than 1440 is the day after. */
  readonly end: number | null;
}
const RANGE = new RegExp(
  `(?<![\\w/.:-])(?:(from|between|at|@) ?)?(${CLOCK})\\s?(?:-|–|—|to|until|till|and)\\s?(${CLOCK})${NO_MORE}`,
  'gi',
);
const AT = new RegExp(`(?:(?<!\\w)(?:at|from) |@ ?)(${CLOCK})(?: ?o['’]?clock)?${NO_MORE}`, 'i');
const CLEAR = new RegExp(`(?<![\\w/.:-])(${CLEAR_CLOCK})${NO_MORE}`, 'i');

const blank_between = (words: string, from: number, to: number): boolean =>
  from <= to && !/\w/.test(words.slice(from, to));
function read_range(words: string, date: { from: number; to: number } | null): Times | null {
  for (const found of words.matchAll(RANGE)) {
    const from = found.index;
    const to = from + found[0].length;
    const [, lead, first, second] = found;
    if (/and/i.test(found[0]) && lead?.toLowerCase() !== 'between') continue;
    // "chapters 9-10" is no time, and "friday 9-10" is one.
    const clear = [first!, second!].some((one) => /[:apnd]/i.test(one));
    const beside =
      date !== null &&
      (blank_between(words, date.to, from) ||
        (blank_between(words, to, date.from) && !/to|until|till/i.test(found[0])));
    if (!lead && !clear && !beside) continue;
    const start = read_clock(first!);
    const end = read_clock(second!);
    if (!start || !end) continue;
    const begins = match_half(start, end, first!);
    return { from, to, start: begins, end: end_after(begins.minutes, end) };
  }
  return null;
}
/** In "1-2pm" and "10-11am" the last half counts for both. */
function match_half(start: Clock, end: Clock, words: string): Clock {
  if (start.sure || !end.sure || /[ap]\.?m/i.test(words)) return start;
  const hour = start.minutes % 720;
  const same = hour + (end.minutes >= 720 ? 720 : 0);
  const minutes = same < end.minutes ? same : hour + (end.minutes >= 720 ? 0 : 720);
  return { minutes, sure: true };
}
function end_after(start: number, end: Clock): number {
  if (!end.sure) {
    const early = end.minutes % 720;
    return [early, early + 720].find((minutes) => minutes > start) ?? early + 1440;
  }
  return end.minutes > start ? end.minutes : end.minutes + 1440;
}
function read_time(words: string): Times | null {
  for (const pattern of [AT, CLEAR]) {
    const found = pattern.exec(words);
    const start = found && read_clock(found[1]!);
    if (start) return { from: found.index, to: found.index + found[0].length, start, end: null };
  }
  return null;
}
const LENGTH = new RegExp(
  `(?<!\\w)for (?:(half an hour)|(an hour and a half)|(\\d+[.,]\\d+|${COUNT.slice(1, -1)})\\s?(hours?|hrs?|h|minutes?|mins?|m)(?:\\s?(?:and )?(\\d{1,2})(?:\\s?(?:minutes?|mins?|m))?)?)${NO_MORE}`,
  'i',
);
function read_length(found: Found): number {
  const [, half, more, count, unit, minutes] = found;
  if (half) return 30;
  if (more) return 90;
  const number = /[.,]/.test(count!) ? Number(count!.replace(',', '.')) : count_of(count!);
  return Math.round(number * (unit!.toLowerCase().startsWith('h') ? 60 : 1)) + Number(minutes ?? 0);
}

const at_minutes = (day: number, minutes: number): { day: Day; time: Time } => {
  const on = day + Math.floor(minutes / 1440);
  const left = ((minutes % 1440) + 1440) % 1440;
  const two = (value: number) => String(value).padStart(2, '0');
  return { day: day_of(on), time: `${two(Math.floor(left / 60))}:${two(left % 60)}` };
};
/** The words without the places that were read, and without a word such as "on" before them. */
function others(words: string, read: readonly { from: number; to: number }[]): string {
  let text = words;
  for (const { from, to } of [...read].sort((a, b) => b.from - a.from))
    text = `${text.slice(0, from).replace(/(?:^|\s)(?:on|by|due|from|for|starting)\s*$/i, ' ')} ${text.slice(to)}`;
  return text
    .replace(/\s+([,;])/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, '');
}

/**
 * Finds one date in what a person typed, and gives back the other words. Null if there is none.
 * Show `sayDate` of the answer before you take it.
 */
export function readDate(
  words: string,
  now: { readonly day: Day; readonly time: Time },
  wanted: Wanted,
  first_day: DateSettings['first_day'],
): ReadDate | null {
  const today = number_of(now.day);
  const minute = Number(now.time.slice(0, 2)) * 60 + Number(now.time.slice(3));
  // All patterns expect one plain space. `\s` is also a tab and a space that does not break.
  const text = words.replace(/\s+/g, ' ').trim();
  const timed = wanted !== 'day';
  const result = (
    start: { day: Day; time: Time | null },
    until: Moment | null,
    read: readonly { from: number; to: number }[],
    guessed: ReadDate['guessed'],
  ): ReadDate => ({ ...start, until, rest: others(text, read), guessed });

  const spoken = read_days(text, today, first_weekday(first_day), wanted === 'span');
  if (spoken === 'impossible') return null;
  // Dates become blank before the times are read: "3-5 may" is no time.
  const blank = spoken
    ? text.slice(0, spoken.from) + ' '.repeat(spoken.to - spoken.from) + text.slice(spoken.to)
    : text;
  const times = timed
    ? ((wanted === 'span' ? read_range(blank, spoken) : null) ?? read_time(blank))
    : null;

  if (!spoken && timed) {
    const soon = new RegExp(
      `(?<!\\w)in (?:(half an hour)|${COUNT} (hours?|hrs?|h|minutes?|mins?))${NO_MORE}`,
      'i',
    ).exec(text);
    if (soon) {
      const by = soon[1] ? 30 : count_of(soon[2]!) * (/^h/i.test(soon[3]!) ? 60 : 1);
      const place = { from: soon.index, to: soon.index + soon[0].length };
      return result(at_minutes(today, minute + by), null, [place], null);
    }
  }
  if (!spoken && !times) return null;

  const part = spoken?.part && timed ? spoken.part : undefined;
  if (!times) {
    const place = { from: spoken!.from, to: timed ? spoken!.part_to : spoken!.to };
    if (part && spoken!.last === null)
      return result(at_minutes(spoken!.day, PART_TIMES[part]!), null, [place], 'time');
    const until = spoken!.last === null ? null : { day: day_of(spoken!.last), time: null };
    return result({ day: day_of(spoken!.day), time: null }, until, [place], null);
  }

  const late = part !== undefined && part !== 'morning';
  let start = times.start.minutes;
  if (part && !times.start.sure) start = (start % 720) + (late ? 720 : 0);
  const passed = start <= minute;
  let day = spoken ? spoken.day : passed ? today + 1 : today;
  if (spoken?.weekly && day === today && passed) day += 7;
  const read: { from: number; to: number }[] = [times];
  if (spoken) read.push({ from: spoken.from, to: spoken.part_to });
  let end = times.end;
  if (end !== null && end <= start) end += 720;
  const length = wanted === 'span' && end === null ? LENGTH.exec(blank) : null;
  if (length) {
    end = start + read_length(length);
    read.push({ from: length.index, to: length.index + length[0].length });
  }
  const until =
    end !== null
      ? at_minutes(day, end)
      : spoken && spoken.last !== null
        ? { day: day_of(spoken.last), time: null }
        : null;
  return result(at_minutes(day, start), until, read, spoken ? null : 'day');
}

interface SpokenDays extends Said {
  /** The last day of "3 to 5 may". */
  readonly last: number | null;
  /** Where "morning" in "friday morning" ends. */
  readonly part_to: number;
}
/** "Impossible" for a date that cannot be taken. Then no part of the words counts, also not a time. */
function read_days(
  text: string,
  today: number,
  first: number,
  span: boolean,
): SpokenDays | 'impossible' | null {
  const short = new RegExp(
    `(?<![\\w/.:-])(?:from )?(\\d{1,2})${TH}?\\.?\\s?(?:-|–|—|to|until)\\s?(\\d{1,2})${TH}?\\.?(?: of)? ?(${MONTH}\\.?(?:,? ${YEAR})?)${NO_MORE}`,
    'i',
  ).exec(text);
  if (short) {
    const month = month_of(short[4]!);
    const day = in_year(today, month, Number(short[1]), short[5]);
    const last = day === null ? null : real(parts(day).y, month, Number(short[2]));
    if (!span || day === null || last === null || last <= day) return 'impossible';
    const from = short.index;
    const to = from + short[0].length;
    return { from, to, part_to: to, day, last, weekly: false, part: undefined };
  }
  const all = days_in(text, today, first);
  if (!all) return 'impossible';
  for (const [index, first] of all.entries()) {
    const second = all[index + 1];
    if (second && /^\s*(?:-|–|—|to|until|till)\s*$/i.test(text.slice(first.to, second.from))) {
      let last = second.day;
      while (second.weekly && last <= first.day) last += 7;
      // 60 days can end between the two, such as on 1 March for "28 dec to 3 jan".
      const year_later = add_months(last, 12);
      if (last <= first.day && year_later - first.day < 60) last = year_later;
      // A place that takes one day gets the first one.
      if (!span) return { ...first, last: null, part: undefined, part_to: first.to };
      if (last > first.day)
        return { ...first, to: second.to, part_to: second.to, last, part: undefined };
    }
  }
  const timely = new RegExp(`^\\s*(?:,\\s*)?(?:at |@|from |${CLEAR_CLOCK})`, 'i');
  const chosen = all.findLast((one) => timely.test(text.slice(one.to))) ?? all.at(-1);
  if (!chosen) return null;
  const until =
    span && chosen.day > today && /(?<!\w)(?:until|till) $/i.exec(text.slice(0, chosen.from));
  if (until && !timely.test(text.slice(chosen.to)))
    return {
      ...chosen,
      from: until.index,
      part_to: chosen.to,
      day: today,
      last: chosen.day,
      part: undefined,
    };
  const many =
    span && new RegExp(`^ for ${COUNT} (days|weeks?)${NO_MORE}`, 'i').exec(text.slice(chosen.to));
  if (many) {
    const to = chosen.to + many[0].length;
    const last = shifted(chosen.day, count_of(many[1]!), many[2]!) - 1;
    return { ...chosen, to, part_to: to, last, part: undefined };
  }
  const part = new RegExp(`^ (?:in the )?${PART}${NO_MORE}`, 'i').exec(text.slice(chosen.to));
  return {
    ...chosen,
    last: null,
    part: chosen.part ?? part?.[1]?.toLowerCase(),
    part_to: chosen.to + (part?.[0].length ?? 0),
  };
}
