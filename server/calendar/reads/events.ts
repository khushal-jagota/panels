/** What the screens and agents read of events. Nothing here writes. */
import type { ReadSql } from '../../core/database/contracts.ts';
import type {
  DayRange,
  DaysAnswer,
  DaysQuestion,
  EventAnswer,
  EventCopy,
  EventOnDay,
  EventQuestion,
  Instant,
  NotRead,
  OriginalStart,
  SavedState,
} from '../../shared/calendar.ts';
import type { Asker } from '../../shared/identity.ts';
import { person_who_looks, seen_calendars } from '../data/accounts.ts';
import type { CalendarRow, SeenCalendar } from '../data/accounts.ts';
import {
  address_key,
  days_by_themselves,
  event_at,
  events_where,
  series_of,
} from '../data/events.ts';
import type { EventRow } from '../data/events.ts';
import { ics_file } from '../logic/ics.ts';
import { ALL_DATES, unread_dates } from '../logic/read_dates.ts';
import { can_reach, other_guests, rights_of } from '../logic/rights.ts';
import { editable_rule } from '../logic/rule.ts';
import { as_start, days_of, nearest_day } from '../logic/series.ts';
import {
  add_days,
  add_seconds,
  clock_in,
  day_in,
  range_of,
  range_of_days,
} from '../logic/times.ts';
import { virtual_day, with_rule } from '../write.ts';
import { in_turn, times_of } from './one_time.ts';
import type { OneTime } from './one_time.ts';

export function read_days(
  sql: ReadSql,
  viewer: Asker,
  question: DaysQuestion,
  now: Instant,
): DaysAnswer {
  const { dates, time_zone, not_over, at_most, organizer, guest, my_answer, words } = question;
  const seen = seen_calendars(sql, person_who_looks(sql, viewer));
  const calendar_ids =
    question.calendar_ids ??
    seen.filter(({ shown }) => shown).map(({ calendar_id }) => calendar_id);
  const range = dates && range_of_days(dates, time_zone);
  const found = times_of(sql, {
    ...{ calendar_ids, range, time_zone, now, not_over },
    ...(guest !== undefined && { guest: address_key(guest) }),
    ...(organizer !== undefined && { organizer: address_key(organizer) }),
    fits: ({ fields }) => my_answer === undefined || fields.my_answer === my_answer,
  });
  const turn = { time_zone, now, not_over };
  const kept = at_most === undefined ? found : in_turn(found, turn).slice(0, at_most);
  // A list that is full misses nothing after its last event.
  const last = not_over && kept.length < found.length ? kept.at(-1) : undefined;
  const looked_at: DayRange = dates ?? {
    from: not_over ? day_in(now, time_zone) : ALL_DATES.from,
    until: last
      ? add_days(day_in(range_of(last.when, time_zone).from, time_zone), 1)
      : ALL_DATES.until,
  };
  const by_id = new Map(seen.map((one) => [one.calendar_id, one]));
  const events = kept
    .map((time) => ({ time, start: range_of(time.when, time_zone).from }))
    .sort(
      (a, b) =>
        whole(a.time) - whole(b.time) ||
        compare(a.start, b.start) ||
        compare(a.time.row.fields.title, b.time.row.fields.title),
    )
    .map(({ time }) => on_day(time, by_id.get(time.row.calendar_ids[0]!)!, time_zone));
  return {
    events,
    not_read: calendar_ids.flatMap((id) => gaps(id, by_id.get(id), looked_at)),
    more: kept.length < found.length,
    ...(words !== undefined && { words_did_not_count: true }),
  };
}
const whole = ({ when }: OneTime): number => (when.is === 'whole_days' ? 0 : 1);
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The parts of the dates that the home did not read in this calendar. */
function gaps(calendar_id: string, calendar: CalendarRow | undefined, dates: DayRange): NotRead[] {
  if (!calendar) return [{ ...dates, calendar_id }];
  if (!can_reach(calendar.fields.access, 'busy_times')) return [];
  return unread_dates(calendar, dates).map((part) => ({ ...part, calendar_id }));
}

/** The day by itself counts, if something is open there. */
const state_row = ({ row, series }: OneTime): EventRow =>
  row.state === 'saved' && series ? series : row;
function saved_state(row: EventRow): SavedState {
  return row.state === 'refused' ? { is: 'refused', why: row.state_why ?? '' } : { is: row.state };
}
const rights = ({ facts, fields }: EventRow, calendar: SeenCalendar) =>
  rights_of({
    ...{ service: calendar.service, cannot: calendar.cannot, access: calendar.fields.access },
    ...{ cancelled: facts.cancelled, organizer: facts.organizer, guests: fields.guests },
    ...{ guests_can: fields.guests_can, kind: fields.kind },
  });
const day_of = ({ row }: OneTime): OriginalStart | null => row.day || row.day_alone;

function on_day(time: OneTime, calendar: SeenCalendar, zone: string): EventOnDay {
  const { row, series, when } = time;
  const { fields, facts } = row;
  const asked = other_guests(fields.guests);
  const [calendar_id, ...other_calendar_ids] = row.calendar_ids;
  return {
    event_id: row.event_id,
    day: day_of(time),
    repeats: series ? 'series' : day_of(time) === null ? 'no' : 'day_alone',
    calendar_id: calendar_id!,
    other_calendar_ids,
    title: fields.title,
    when,
    on_screen:
      when.is === 'whole_days'
        ? null
        : { start: clock_in(when.start.at, zone), end: clock_in(when.end.at, zone) },
    kind: fields.kind,
    place: fields.place,
    call: fields.call,
    busy: fields.busy,
    my_answer: fields.my_answer,
    has_other_guests: asked.length > 0,
    all_others_declined: asked.length > 0 && asked.every(({ answer }) => answer === 'no'),
    cancelled: facts.cancelled,
    details_hidden: facts.details_hidden,
    colour_in_service: facts.colour_in_service,
    colour_here: row.colour_here,
    change_details: rights(row, calendar).change_details,
    state: saved_state(state_row(time)),
  };
}

// ---- One event --------------------------------------------------------------------------------

function days_with(sql: ReadSql, series: EventRow): EventRow[] {
  return days_by_themselves(sql, series.event_id);
}
/** The day of the series with this name. Undefined: the series leaves it out, or never had it. */
function named_day(sql: ReadSql, series: EventRow, day: OriginalStart): OneTime | undefined {
  const own = days_with(sql, series);
  const row = own.find((one) => one.day === day);
  if (row) return row.deleted || row.cut_off ? undefined : { row, series, when: row.fields.when };
  const theirs = series.their_days?.days.find((one) => one.day === day);
  const at = as_start(day);
  const range = { from: add_seconds(at, -1), until: add_seconds(at, 1) };
  const found =
    theirs ??
    days_of({ ...series_of(series, own), changed: [] }, range, 'UTC').find(
      (one) => one.day === day,
    );
  return found && { row: virtual_day(series, found.when, day), series, when: found.when };
}
/** An event, or one day of a series. Without a day, a series gives its day that is nearest to now. */
function open_time(
  sql: ReadSql,
  { event_id, day, time_zone }: EventQuestion,
  now: Instant,
): OneTime | undefined {
  const row = event_at(sql, event_id);
  if (row?.deleted) return undefined;
  if (!row) {
    const alone = days_by_themselves(sql, event_id)
      .filter((one) => !one.deleted && !one.cut_off && (day === null || one.day === day))
      .map((one): OneTime => ({ row: one, series: null, when: one.fields.when }));
    return in_turn(alone, { time_zone, now })[0];
  }
  if (!row.fields.rule.length)
    return day === null || day === row.day_alone
      ? { row, series: null, when: row.fields.when }
      : undefined;
  if (day !== null) return named_day(sql, row, day);
  const nearest = nearest_day(series_of(row, days_with(sql, row)), now, time_zone);
  return nearest ? named_day(sql, row, nearest.day) : undefined;
}
export function read_event(
  sql: ReadSql,
  viewer: Asker,
  question: EventQuestion,
  now: Instant,
): EventAnswer {
  const time = open_time(sql, question, now);
  const seen = seen_calendars(sql, person_who_looks(sql, viewer));
  if (!time) {
    const was_there = sql.get('SELECT 1 FROM calendar_outside_ids WHERE id=?', [question.event_id]);
    const still_reads = seen.some(
      ({ complete, fields }) => !complete && fields.access !== 'nothing',
    );
    const row = event_at(sql, question.event_id);
    return { is: was_there && still_reads && !row ? 'not_read' : 'gone' };
  }
  const { row, series } = time;
  const calendar = seen.find(({ calendar_id }) => calendar_id === row.calendar_ids[0])!;
  const { fields, facts } = series ? with_rule(row, series) : row;
  return {
    is: 'there',
    event: {
      ...fields,
      ...on_day(time, calendar, question.time_zone),
      editable_rule: editable_rule(fields.rule, (series ?? row).fields.when),
      organizer: facts.organizer,
      guest_list_complete: facts.guest_list_complete,
      reminders_that_count:
        fields.reminders.are === 'own'
          ? fields.reminders.reminders
          : calendar.fields.usual_reminders,
      rights: rights(row, calendar),
      copies: copies_of(sql, time),
      refused_change: state_row(time).refused_change,
      made_at: facts.made_at,
      changed_at: facts.changed_at,
    },
  };
}
/** The same meeting in the other accounts, and for a day of a series the same day. */
function copies_of(sql: ReadSql, time: OneTime): EventCopy[] {
  const { shared_uid, account_id } = time.row;
  if (shared_uid === null) return [];
  const day = day_of(time);
  return events_where(
    sql,
    "e.shared_uid=? AND e.account_id<>? AND e.deleted=0 AND e.cut_off=0 AND e.day=''",
    [shared_uid, account_id],
  ).flatMap((other) => {
    const same_day = other.fields.rule.length ? day && named_day(sql, other, day) : undefined;
    if (other.fields.rule.length ? !same_day : other.day_alone !== day) return [];
    const { event_id, facts, fields, calendar_ids } = same_day ? same_day.row : other;
    return {
      ...{ event_id, day, account_id: other.account_id, calendar_id: calendar_ids[0]! },
      organizes: facts.organizer?.me ?? true,
      my_answer: fields.my_answer,
    };
  });
}
/** Null if it is not there. Without a day, a series comes as a whole. */
export function read_event_file(
  sql: ReadSql,
  question: EventQuestion,
  now: Instant,
): { readonly name: string; readonly text: string } | null {
  const { event_id, day } = question;
  const row = event_at(sql, event_id);
  const time = open_time(sql, question, now);
  if (!time) return null;
  const is_series = day === null && row !== undefined && time.series !== null;
  const shown = is_series ? row : time.row;
  const days = is_series ? days_with(sql, row) : [];
  return {
    name: `${
      shown.fields.title
        .replace(/[^\p{L}\p{N}-]+/gu, ' ')
        .trim()
        .slice(0, 80) || 'Event'
    }.ics`,
    text: ics_file(shown, days, now),
  };
}
