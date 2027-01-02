/**
 * The days of a series, worked out from its rule at each question. Nobody else reads a rule, so
 * that the home can also store each day later. `rrule-temporal` reads the RRULE lines only.
 */
import { RRuleTemporal } from 'rrule-temporal';
import type {
  Day,
  DayRange,
  Instant,
  OriginalStart,
  RuleLines,
  TimeRange,
  TimeZone,
  When,
} from '../../shared/calendar.ts';
import { MOST_RULE_STEPS } from '../configuration.ts';
import {
  add_days,
  add_seconds,
  at_clock,
  clock_in,
  day_in,
  days_apart,
  instant_text,
  is_over,
  in_zone,
  meets,
  NO_END,
  range_of,
  seconds_between,
  widest_range,
} from './times.ts';

export interface SeriesDay {
  readonly day: OriginalStart;
  readonly when: When;
}
export interface Series {
  /** The first day. */
  readonly when: When;
  readonly rule: RuleLines;
  /** Days that stand by themselves, where they stand now. */
  readonly changed: readonly SeriesDay[];
  readonly deleted: ReadonlySet<OriginalStart>;
  /** The days of the service, when ours were different. They count inside their dates. */
  readonly theirs: { readonly dates: DayRange; readonly days: readonly SeriesDay[] } | null;
}

// ---- The rule -------------------------------------------------------------------------------

/** Starts of days as text: an instant, or a day at midnight UTC for whole days. */
interface Starts {
  /** Both ends are part of it. */
  between(from: Instant, until: Instant): Instant[];
  /** The first one after it, or at it. */
  after(from: Instant): Instant | null;
  before(until: Instant): Instant | null;
}
const zone_of = (when: When): TimeZone =>
  when.is === 'times' ? (when.start.time_zone ?? 'UTC') : 'UTC';
const start_of = (when: When): Instant =>
  when.is === 'times' ? when.start.at : `${when.first}T00:00:00Z`;
const as_day = (when: When, start: Instant): OriginalStart =>
  when.is === 'times' ? start : start.slice(0, 10);
export const as_start = (day: OriginalStart): Instant =>
  day.length === 10 ? `${day}T00:00:00Z` : day;

/** Such as `EXDATE;TZID=Europe/London:20270112T090000,20270119T090000`. */
function dates_of_line(line: string, when: When): Instant[] {
  const [head, values = ''] = split_line(line);
  const zone = /;TZID=([^;:]+)/i.exec(head)?.[1] ?? zone_of(when);
  return values.split(',').map((value) => start_of_value(value.split('/')[0]!, when, zone));
}
function start_of_value(value: string, when: When, zone: TimeZone): Instant {
  const [, year, month, date, hour, minute, second, utc] =
    /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(value.trim()) ?? [];
  if (!year) throw new Error(`The date ${value} is not one that we can read.`);
  const day: Day = `${year}-${month}-${date}`;
  if (when.is === 'whole_days') return `${day}T00:00:00Z`;
  const own = zone_of(when);
  if (!hour) return at_clock(day, clock_in(when.start.at, own).slice(11), own);
  return at_clock(day, `${hour}:${minute}:${second}`, utc ? 'UTC' : zone);
}
function split_line(line: string): [string, string] {
  const colon = line.indexOf(':');
  return [line.slice(0, colon), line.slice(colon + 1)];
}
const name_of = (line: string): string => /^\w+/.exec(line)?.[0].toUpperCase() ?? '';
type Parts = ReadonlyMap<string, string>;
export const parts_of = (line: string): Parts =>
  new Map(
    split_line(line)[1]
      .split(';')
      .filter(Boolean)
      .map((part) => {
        const [name, value = ''] = part.split('=');
        return [name!.trim().toUpperCase(), value.trim().toUpperCase()] as const;
      }),
  );
const line_of = (name: string, parts: Parts): string =>
  `${name}:${[...parts].map(([part, value]) => `${part}=${value}`).join(';')}`;
const stamp = (at: Instant): string => at.replace(/[-:]/g, '');

/** The last moment that UNTIL lets in. A service writes it as a day, in UTC, or in no zone. */
export function until_of(value: string, when: When): Instant {
  const zone = zone_of(when);
  if (when.is === 'whole_days') return `${iso_day(value)}T23:59:59Z`;
  if (value.length === 8) return at_clock(iso_day(value), '23:59:59', zone);
  return start_of_value(value, when, zone);
}
const iso_day = (value: string): Day =>
  `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;

function rule_starts(line: string, when: When): Starts {
  const parts = new Map(parts_of(line));
  if (['MINUTELY', 'SECONDLY'].includes(parts.get('FREQ') ?? ''))
    throw new Error('The event repeats more than once in an hour.');
  const until = parts.get('UNTIL');
  if (until !== undefined) parts.set('UNTIL', stamp(until_of(until, when)));
  const rule = new RRuleTemporal({
    rruleString: line_of('RRULE', parts),
    dtstart: in_zone(start_of(when), zone_of(when)),
    maxIterations: MOST_RULE_STEPS,
    maxCandidateEvaluations: MOST_RULE_STEPS * 10,
  });
  const at = (text: Instant) => in_zone(text, 'UTC');
  const text = (found: Temporal.ZonedDateTime | null) => found && instant_text(found);
  return {
    between: (from, to) =>
      from > to ? [] : rule.between(at(from), at(to), true).map((found) => instant_text(found)),
    after: (from) => text(rule.next(at(from), true)),
    before: (to) => text(rule.previous(at(to), false)),
  };
}
function list_starts(starts: readonly Instant[]): Starts {
  const sorted = [...new Set(starts)].sort();
  return {
    between: (from, to) => sorted.filter((one) => one >= from && one <= to),
    after: (from) => sorted.find((one) => one >= from) ?? null,
    before: (to) => sorted.findLast((one) => one < to) ?? null,
  };
}
/** All lines together, without the days of EXDATE and EXRULE. */
function starts_of({ when, rule }: Pick<Series, 'when' | 'rule'>): Starts {
  const lines = (name: string) => rule.filter((line) => name_of(line) === name);
  const rules = lines('RRULE');
  const own = [
    ...rules.map((line) => rule_starts(line, when)),
    list_starts([
      ...lines('RDATE').flatMap((line) => dates_of_line(line, when)),
      // Without an RRULE, the first day is one of the list.
      ...(rules.length ? [] : [start_of(when)]),
    ]),
  ];
  const without = [
    ...lines('EXRULE').map((line) => rule_starts(line, when)),
    list_starts(lines('EXDATE').flatMap((line) => dates_of_line(line, when))),
  ];
  const is_out = (start: Instant) => without.some((one) => one.between(start, start).length > 0);
  const walk = (step: () => Instant | null): Instant | null => {
    for (let found = step(); found !== null; found = step()) if (!is_out(found)) return found;
    return null;
  };
  const first = (found: (Instant | null)[]) => found.filter((one) => one !== null).sort();
  return {
    between: (from, until) =>
      [...new Set(own.flatMap((one) => one.between(from, until)))]
        .filter((start) => !is_out(start))
        .sort(),
    after(from) {
      let next = from;
      return walk(() => {
        const found = first(own.map((one) => one.after(next)))[0] ?? null;
        if (found !== null) next = add_seconds(found, 1);
        return found;
      });
    },
    before(until) {
      let next = until;
      return walk(() => (next = first(own.map((one) => one.before(next))).at(-1) ?? '') || null);
    },
  };
}

// ---- The days -------------------------------------------------------------------------------

/** Each day is as long as the first one. */
export function when_on(first: When, day: OriginalStart): When {
  if (first.is === 'whole_days')
    return { ...first, first: day, until: add_days(day, days_apart(first.first, first.until)) };
  const length = seconds_between(first.start.at, first.end.at);
  return {
    ...first,
    start: { ...first.start, at: day },
    end: { ...first.end, at: add_seconds(day, length) },
  };
}
const length_of = (when: When): number => {
  const { from, until } = range_of(when, 'UTC');
  return seconds_between(from, until);
};
/**
 * The days of the service count by where they stand, and not on the first and the last of its
 * dates, because nobody knows in which zone it cut them.
 */
export function is_inside(when: When, { from, until }: DayRange): boolean {
  const day = when.is === 'times' ? when.start.at.slice(0, 10) : when.first;
  return day > from && day < add_days(until, -1);
}

class Days {
  private readonly series: Series;
  private readonly starts: Starts;
  /** Days that no rule gives. */
  private readonly extra: readonly SeriesDay[];
  private readonly by_themselves: ReadonlySet<OriginalStart>;
  constructor(series: Series) {
    const { changed, deleted, theirs } = series;
    this.series = series;
    this.starts = starts_of(series);
    this.by_themselves = new Set([...deleted, ...changed.map(({ day }) => day)]);
    const ours = theirs ? changed.filter(({ when }) => !is_inside(when, theirs.dates)) : changed;
    this.extra = [
      ...ours,
      ...(theirs?.days.filter((one) => is_inside(one.when, theirs.dates)) ?? []),
    ];
  }
  /** Null if the day stands by itself. */
  private of_rule(start: Instant): SeriesDay | null {
    const { when: first, theirs } = this.series;
    const day = as_day(first, start);
    if (this.by_themselves.has(day)) return null;
    const when = when_on(first, day);
    return theirs && is_inside(when, theirs.dates) ? null : { day, when };
  }
  in(range: TimeRange, zone: TimeZone): SeriesDay[] {
    const first = this.series.when;
    // Whole days are midnight UTC here, and up to 14 hours away in the zone of who looks.
    const slack = first.is === 'times' ? 0 : 14 * 3600;
    const of_rule = this.starts.between(
      add_seconds(range.from, -length_of(first) - slack),
      add_seconds(range.until, slack),
    );
    return [
      ...of_rule.map((start) => this.of_rule(start)).filter((one) => one !== null),
      ...this.extra,
    ]
      .filter(({ when }) => meets(range_of(when, zone), range))
      .sort((a, b) => by_start(a, b, zone));
  }
  /** The first one that starts then or later. */
  after(at: Instant, zone: TimeZone): SeriesDay | null {
    const found = this.extra.filter(({ when }) => range_of(when, zone).from >= at);
    const slack = this.series.when.is === 'times' ? 0 : -14 * 3600;
    for (
      let start = this.starts.after(add_seconds(at, slack));
      start !== null;
      start = this.starts.after(add_seconds(start, 1))
    ) {
      const one = this.of_rule(start);
      if (!one || range_of(one.when, zone).from < at) continue;
      found.push(one);
      break;
    }
    return found.sort((a, b) => by_start(a, b, zone))[0] ?? null;
  }
  /** The last one that starts before then. */
  before(at: Instant, zone: TimeZone): SeriesDay | null {
    const found = this.extra.filter(({ when }) => range_of(when, zone).from < at);
    const slack = this.series.when.is === 'times' ? 0 : 14 * 3600;
    for (
      let start = this.starts.before(add_seconds(at, slack));
      start !== null;
      start = this.starts.before(start)
    ) {
      const one = this.of_rule(start);
      if (!one || range_of(one.when, zone).from >= at) continue;
      found.push(one);
      break;
    }
    return found.sort((a, b) => by_start(a, b, zone)).at(-1) ?? null;
  }
}
const by_start = (a: SeriesDay, b: SeriesDay, zone: TimeZone): number => {
  const [one, other] = [range_of(a.when, zone).from, range_of(b.when, zone).from];
  return one < other ? -1 : one > other ? 1 : 0;
};

/** The one way to the days of a series. `zone` is the one of who looks, for whole days. */
export const days_of = (series: Series, range: TimeRange, zone: TimeZone): SeriesDay[] =>
  new Days(series).in(range, zone);
/** The day that runs now, or the next one. */
export function next_day(series: Series, now: Instant, zone: TimeZone): SeriesDay | null {
  const days = new Days(series);
  const running = days.in({ from: now, until: add_seconds(now, 1) }, zone);
  return running[0] ?? days.after(now, zone);
}
/** The last day that is over. */
export function last_day(series: Series, now: Instant, zone: TimeZone): SeriesDay | null {
  const days = new Days(series);
  let found = days.before(now, zone);
  while (found && !is_over(range_of(found.when, zone), now))
    found = days.before(range_of(found.when, zone).from, zone);
  return found;
}
export function nearest_day(series: Series, now: Instant, zone: TimeZone): SeriesDay | null {
  const days = new Days(series);
  const [before, after] = [days.before(now, zone), days.after(now, zone)];
  if (!before || !after) return before ?? after;
  const far = ({ when }: SeriesDay) => Math.abs(seconds_between(now, range_of(when, zone).from));
  return far(before) < far(after) ? before : after;
}
/** Where the series ends, for the index. `NO_END` if it does not, or if it is not worth a look. */
export function end_of({ when, rule }: Pick<Series, 'when' | 'rule'>): Instant {
  const ends = rule
    .filter((line) => name_of(line) === 'RRULE')
    .map((line) => parts_of(line))
    .every((parts) => parts.has('UNTIL') || Number(parts.get('COUNT') ?? Infinity) <= 1000);
  if (!ends) return NO_END;
  const last = starts_of({ when, rule }).before(NO_END);
  return last === null
    ? widest_range(when).until
    : widest_range(when_on(when, as_day(when, last))).until;
}
/** The day of the clock there on which the rule ends. A cut series ends in the night after its last day. */
export function last_day_of_rule(line: string, until: string, when: When): Day {
  const zone = zone_of(when);
  const end = until_of(until, when);
  if (
    when.is === 'times' &&
    clock_in(end, zone).slice(11) < clock_in(when.start.at, zone).slice(11)
  ) {
    const last = starts_of({ when, rule: [line] }).before(add_seconds(end, 1));
    if (last !== null) return day_in(last, zone);
  }
  return day_in(end, zone);
}
/** Throws if the home cannot work out the days of this rule. */
export function check_rule(series: Pick<Series, 'when' | 'rule'>): void {
  starts_of(series).after(start_of(series.when));
}

// ---- "This and following" -------------------------------------------------------------------

export interface Cut {
  /** The rule of the old series, which ends before the day. Null if no day is left. */
  readonly before: RuleLines | null;
  /** The rule of a new series that starts on the day. */
  readonly after: RuleLines;
}
export function cut({ when, rule }: Pick<Series, 'when' | 'rule'>, day: OriginalStart): Cut {
  const at = as_start(day);
  const last: Instant = add_seconds(at, -1);
  const until = when.is === 'times' ? stamp(last) : stamp(last).slice(0, 8);
  const listed = (line: string, keep: (start: Instant) => boolean): string[] => {
    const [head, values] = split_line(line);
    const kept = values
      .split(',')
      .filter((value) => keep(dates_of_line(`${head}:${value}`, when)[0]!));
    return kept.length ? [`${head}:${kept.join(',')}`] : [];
  };
  const before: string[] = [];
  const after: string[] = [];
  for (const line of rule) {
    if (!/^(RRULE|EXRULE)$/.test(name_of(line))) {
      before.push(...listed(line, (start) => start < at));
      after.push(...listed(line, (start) => start >= at));
      continue;
    }
    const parts = parts_of(line);
    const count = parts.get('COUNT');
    const gone = rule_starts(line, when).between(start_of(when), last).length;
    const ended = parts.get('UNTIL');
    const over = ended !== undefined && until_of(ended, when) < at;
    if (gone > 0) {
      const shorter = new Map(parts);
      shorter.delete('COUNT');
      if (!over) shorter.set('UNTIL', until);
      before.push(line_of(name_of(line), shorter));
    }
    if (over || (count !== undefined && Number(count) <= gone)) continue;
    after.push(
      count === undefined
        ? line
        : line_of(name_of(line), new Map(parts).set('COUNT', String(Number(count) - gone))),
    );
  }
  const is_empty = starts_of({ when, rule }).before(at) === null;
  return { before: is_empty ? null : before, after };
}
/** The day of a clock time there, to move the name of a day together with its series. */
export function moved_day(day: OriginalStart, from: When, to: When): OriginalStart {
  const [old_zone, new_zone] = [zone_of(from), zone_of(to)];
  const [old_first, new_first] = [start_of(from), start_of(to)];
  const shift = days_apart(day_in(old_first, old_zone), day_in(new_first, new_zone));
  const date = add_days(day_in(as_start(day), old_zone), shift);
  return to.is === 'whole_days'
    ? date
    : at_clock(date, clock_in(new_first, new_zone).slice(11), new_zone);
}
