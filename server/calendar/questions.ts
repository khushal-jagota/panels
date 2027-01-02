/** Checks what a request asks, before the calendar sees it. */
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type {
  Day,
  DayRange,
  DaysQuestion,
  EventQuestion,
  FreeTimesQuestion,
  WorkingHours,
} from '../shared/calendar.ts';
import { add_days, known_zone } from './logic/times.ts';

const wrong = (what: string): PlannerError =>
  new PlannerError('validation', `The question about the calendar is wrong: ${what}.`);
const ANSWERS = ['yes', 'maybe', 'no', 'waiting'];
/** Free times look at each day by itself, so a question without an end would hold the home up. */
const MOST_FREE_DAYS = 370;

function parsed(text: unknown, names: readonly string[]): Record<string, unknown> {
  let question = text;
  if (typeof text === 'string')
    try {
      question = JSON.parse(text);
    } catch {
      throw wrong('it is no JSON');
    }
  if (!is_record(question)) throw wrong('it is no object');
  const other = Object.keys(question).find((name) => !names.includes(name));
  if (other !== undefined) throw wrong(`nobody knows "${other}"`);
  return question;
}
const is_text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 2000;
function is_day(value: unknown): value is Day {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  try {
    return add_days(value, 0) === value;
  } catch {
    return false;
  }
}
function zone_in({ time_zone }: Record<string, unknown>): string {
  const zone = typeof time_zone === 'string' ? known_zone(time_zone) : null;
  if (zone === null) throw wrong('"time_zone" is no zone that we know');
  return zone;
}
function dates_in(value: unknown): DayRange {
  if (!is_record(value) || !is_day(value.from) || !is_day(value.until) || value.from >= value.until)
    throw wrong('"dates" needs a first day and a later one');
  return { from: value.from, until: value.until };
}
function texts_in(value: unknown, name: string): readonly string[] {
  if (!Array.isArray(value) || value.length > 500 || !value.every(is_text))
    throw wrong(`"${name}" is no list of texts`);
  return value as string[];
}
function text_in(value: unknown, name: string): string {
  if (!is_text(value)) throw wrong(`"${name}" is no text`);
  return value;
}
export function days_question(text: unknown): DaysQuestion {
  const question = parsed(text, [
    ...['dates', 'time_zone', 'calendar_ids', 'guest', 'organizer', 'my_answer', 'words'],
    ...['not_over', 'at_most'],
  ]);
  const { dates, calendar_ids, guest, organizer, my_answer, words, not_over, at_most } = question;
  if (my_answer !== undefined && !ANSWERS.includes(my_answer as string))
    throw wrong('"my_answer" is none of the answers');
  if (not_over !== undefined && typeof not_over !== 'boolean')
    throw wrong('"not_over" is neither true nor false');
  if (at_most !== undefined && !(Number.isInteger(at_most) && (at_most as number) > 0))
    throw wrong('"at_most" is no number of events');
  return {
    dates: dates == null ? null : dates_in(dates),
    time_zone: zone_in(question),
    calendar_ids: calendar_ids == null ? null : texts_in(calendar_ids, 'calendar_ids'),
    ...(guest !== undefined && { guest: text_in(guest, 'guest') }),
    ...(organizer !== undefined && { organizer: text_in(organizer, 'organizer') }),
    ...(my_answer !== undefined && { my_answer: my_answer as DaysQuestion['my_answer'] & string }),
    ...(words !== undefined && { words: text_in(words, 'words') }),
    ...(not_over !== undefined && { not_over }),
    ...(at_most !== undefined && { at_most: at_most as number }),
  };
}
/** The dates that an open calendar shows, if it names them. */
export function open_dates(body: unknown): DayRange | null {
  const { dates } = parsed(body ?? {}, ['dates']);
  return dates == null ? null : dates_in(dates);
}
const day_name = (value: unknown): string | null => {
  if (value == null) return null;
  if (is_day(value)) return value;
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) {
    if (!Number.isNaN(Date.parse(value))) return value;
  }
  throw wrong('"day" is no original start');
};
export function event_question(text: unknown): EventQuestion {
  const question = parsed(text, ['event_id', 'day', 'time_zone']);
  return {
    event_id: text_in(question.event_id, 'event_id'),
    day: day_name(question.day),
    time_zone: zone_in(question),
  };
}
function hours_in(value: unknown): WorkingHours | null {
  if (value == null) return null;
  const clock = (text: unknown): text is string =>
    typeof text === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(text);
  if (
    !is_record(value) ||
    !Array.isArray(value.weekdays) ||
    !value.weekdays.every((day) => Number.isInteger(day) && day >= 0 && day <= 6) ||
    !clock(value.from) ||
    !clock(value.until) ||
    value.from >= value.until
  )
    throw wrong('"working_hours" needs weekdays and two clock times');
  return { weekdays: value.weekdays as number[], from: value.from, until: value.until };
}
export function free_times_question(body: unknown): FreeTimesQuestion {
  const question = parsed(body, [
    ...['contact_addresses', 'dates', 'time_zone', 'minutes', 'working_hours', 'without'],
  ]);
  const { minutes, without } = question;
  if (!Number.isInteger(minutes) || (minutes as number) < 1 || (minutes as number) > 1440)
    throw wrong('"minutes" is no length of an event');
  if (without !== undefined && !is_record(without)) throw wrong('"without" names no event');
  const dates = dates_in(question.dates);
  if (add_days(dates.from, MOST_FREE_DAYS) < dates.until)
    throw wrong('free times look at no more than a year');
  return {
    contact_addresses: texts_in(question.contact_addresses, 'contact_addresses'),
    dates,
    time_zone: zone_in(question),
    minutes: minutes as number,
    working_hours: hours_in(question.working_hours),
    ...(without && {
      without: { event_id: text_in(without.event_id, 'event_id'), day: day_name(without.day) },
    }),
  };
}
