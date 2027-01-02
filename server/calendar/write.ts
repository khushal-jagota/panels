/**
 * The one place that changes what the home shows. It is `write` of the calendar's writer, for the
 * shared record of changes: it compares with what the author saw, and gives back the lines.
 */
import { isDeepStrictEqual } from 'node:util';
import type { TransactionSql } from '../core/database/contracts.ts';
import type {
  ChangedFields,
  EventData,
  EventFields,
  FieldsInService,
  OriginalStart,
  SeriesDays,
  When,
} from '../shared/calendar.ts';
import type {
  About,
  AboutNew,
  Act,
  Change,
  Line,
  Stopped,
  Written,
  WrittenThing,
} from '../things/index.ts';
import { calendar_of, service_facts, account_on } from './data/accounts.ts';
import {
  copies_where,
  days_by_themselves,
  event_at,
  NO_FACTS,
  remove_event,
  save_event,
  series_of,
  shown_fields,
  with_revision,
} from './data/events.ts';
import type { EventRow } from './data/events.ts';
import { new_id } from './data/ids.ts';
import { as_start, cut, days_of, moved_day, until_of, parts_of, when_on } from './logic/series.ts';
import { add_seconds } from './logic/times.ts';

export const WRITER = 'event';
/** `part` is agreed for `About`, and comes with the next part of the shared record. */
export type EventAbout<T extends AboutNew = AboutNew> = T & {
  readonly part?: OriginalStart | null;
};
export type EventChange = Omit<Change<EventData>, 'about'> & {
  readonly about: readonly EventAbout[];
};

/** What a reading knows of the service beside the fields. It stands only in this module. */
export interface FromService {
  readonly is_import: boolean;
  readonly row: Pick<
    EventRow,
    'account_id' | 'calendar_ids' | 'shared_uid' | 'day_alone' | 'facts'
  >;
  readonly outside_id: string;
}
const SERVICE_FIELDS = [
  ...['title', 'when', 'rule', 'place', 'notes', 'call', 'guests', 'guests_can', 'kind'],
  ...['reminders', 'busy', 'visibility', 'my_answer'],
] as readonly (keyof FieldsInService)[];
export { SERVICE_FIELDS };
const same = isDeepStrictEqual;

/** Ends the work on a group, so that nothing of it stays. */
class Stop extends Error {
  readonly number: number;
  readonly answer: Stopped<EventData>;
  constructor(number: number, answer: Stopped<EventData>) {
    super('The change did not go in.');
    this.number = number;
    this.answer = answer;
  }
}
const refused = (why: string): Stopped<EventData> => ({ is: 'refused', why });

/** Set while our own reading hands in a change. The shared step calls `write` and cannot pass it on. */
let reading: FromService | null = null;
export function as_reading<T>(from_service: FromService, hand_in: () => T): T {
  reading = from_service;
  try {
    return hand_in();
  } finally {
    reading = null;
  }
}

export function write(
  tx: TransactionSql,
  act: Act,
  changes: readonly EventChange[],
): Written<EventData> {
  const from_service = reading;
  const groups = new Map<string, EventChange[]>();
  for (const change of changes) {
    const name = change.together === undefined ? `#${change.number}` : `=${change.together}`;
    groups.set(name, [...(groups.get(name) ?? []), change]);
  }
  const stopped = new Map<number, Stopped<EventData>>();
  const lines: Line<EventData>[] = [];
  const things = new Map<string, WrittenThing>();
  with_revision(tx, () => {
    for (const group of groups.values())
      try {
        const written = tx.savepoint((scope) =>
          group.map((change) => new OneChange(scope, act, change, from_service).write()),
        );
        for (const one of written) {
          lines.push(...one.lines);
          for (const id of one.ids)
            things.set(id, {
              ...{ kind: 'event', id },
              ...(from_service && { outside_id: from_service.outside_id }),
            });
        }
      } catch (error) {
        if (!(error instanceof Stop)) throw error;
        for (const { number } of group)
          stopped.set(
            number,
            number === error.number
              ? error.answer
              : refused('Another part of this change did not go in, and they belong together.'),
          );
      }
  });
  const is_import = from_service?.is_import && lines.length > 0;
  return {
    stopped,
    lines: is_import
      ? [{ change: lines[0]!.change, what: 'made', about: [], before: null, after: null }]
      : lines,
    things: [...things.values()],
  };
}

class OneChange {
  private readonly tx: TransactionSql;
  private readonly act: Act;
  private readonly change: EventChange;
  private readonly service: FromService | null;
  private readonly lines: Line<EventData>[] = [];
  private readonly ids = new Set<string>();
  constructor(tx: TransactionSql, act: Act, change: EventChange, service: FromService | null) {
    this.tx = tx;
    this.act = act;
    this.change = change;
    this.service = service;
  }
  write(): { lines: readonly Line<EventData>[]; ids: ReadonlySet<string> } {
    const { about, saw, wants } = this.change;
    const [one] = about;
    if (one === undefined || one.kind !== 'event' || about.length !== 1)
      this.stop(refused('A change of the calendar is about one event.'));
    const row = one!.id === null ? undefined : event_at(this.tx, one!.id);
    // A day that came alone is an event of its own here, and its address still names the day.
    const day = one!.part == null || one!.part === row?.day_alone ? null : one!.part;
    if (day === null && (!row || row.deleted)) {
      if (wants === null) {
        // It is gone already, and that is what the author wants.
        if (!row) return this.done();
        this.stop({ is: 'changed_since', now: null });
      }
      if (saw !== null) this.stop({ is: 'changed_since', now: null });
      this.make(one!.id ?? new_id(), wants!, row);
      return this.done();
    }
    if (day !== null) this.on_a_day(one!.id!, day, row);
    else this.on_all(row!);
    return this.done();
  }
  private done() {
    return { lines: this.lines, ids: this.ids };
  }
  private stop(answer: Stopped<EventData>): never {
    throw new Stop(this.change.number, answer);
  }

  // ---- The three ways ---------------------------------------------------------------------------

  private on_all(row: EventRow): void {
    const { saw, wants, way_back } = this.change;
    if (saw === null) this.stop({ is: 'changed_since', now: this.now(row) });
    this.compare(row, saw!.fields);
    const days = saw!.days ?? wants?.days ?? null;
    if (row.fields.rule.length > 0 && days === null && !way_back && !this.service)
      if (wants === null || Object.keys(wants.fields).some((name) => name !== 'colour_here'))
        this.ask_which_days(null);
    if (wants === null) return this.remove(row);
    const to = wants.fields.calendar_id;
    if (to !== undefined && to !== row.calendar_ids[0] && this.is_other_account(row, to))
      return this.move_to_account(row, wants.fields, to);
    this.change_all(row, wants.fields);
  }
  private on_a_day(event_id: string, day: OriginalStart, series: EventRow | undefined): void {
    const { saw, wants } = this.change;
    const row = event_at(this.tx, event_id, day);
    const shown = row && !row.deleted && !row.cut_off ? row : this.of_rule(series, day, row);
    if (series?.deleted && !this.service) this.stop({ is: 'changed_since', now: null });
    const days: SeriesDays | null = (this.service ? 'only_this' : wants?.days) ?? saw?.days ?? null;
    if (days === null) this.ask_which_days(day);
    if (saw === null) {
      if (shown && !this.service)
        this.stop({ is: 'changed_since', now: this.now(shown, 'only_this') });
      const base =
        shown ?? (series ? virtual_day(series, when_on(series.fields.when, day), day) : undefined);
      return this.bring_back_day(event_id, day, base, wants!);
    }
    if (!shown) {
      if (wants === null) return;
      this.stop({ is: 'changed_since', now: null });
    }
    this.compare(this.service || !series ? shown! : with_rule(shown!, series), saw.fields);
    if (days === 'only_this') return this.change_day(shown!, wants?.fields ?? null);
    if (!series) this.stop(refused('The rest of this series is not in your calendar.'));
    const first = this.first_day(series!) === day;
    if (days === 'this_and_following' && !first)
      return this.split(series!, shown!, wants?.fields ?? null);
    if (wants === null) return this.remove(series!);
    const { when, ...fields } = wants.fields;
    this.change_all(series!, {
      ...fields,
      ...(when && { when: first_when(series!.fields.when, shown!.fields.when, when) }),
    });
  }
  private ask_which_days(day: OriginalStart | null): never {
    const choice = (line: string, days: SeriesDays) => ({
      ...{ line, about: this.change.about, words: { days } },
    });
    return this.stop({
      is: 'choose',
      question: 'Which days of this series do you mean?',
      choices: [
        ...(day === null
          ? []
          : [
              choice('Only this one', 'only_this'),
              choice('This and following', 'this_and_following'),
            ]),
        choice('The whole series', 'whole_series'),
      ],
    });
  }

  // ---- What they do -----------------------------------------------------------------------------

  private make(id: string, wants: EventData, old: EventRow | undefined): void {
    const fields = { ...USUAL_FIELDS, ...wants.fields } as EventFields;
    const calendar = calendar_of(this.tx, fields.calendar_id);
    if (!this.service && (!calendar || !fields.when || fields.title === undefined))
      this.stop(refused('A new event needs a calendar, a title and a time.'));
    const { calendar_id, colour_here, ...in_service } = fields;
    const row: EventRow = {
      ...{ event_id: id, day: '', deleted: false, cut_off: false, colour_here },
      ...{
        state: 'saved',
        state_why: null,
        refused_change: null,
        declines: null,
        their_days: null,
      },
      ...(this.service?.row ?? {
        account_id: calendar!.account_id,
        calendar_ids: [calendar_id],
        shared_uid: old?.shared_uid ?? null,
        day_alone: old?.day_alone ?? null,
        facts: NO_FACTS,
      }),
      fields: in_service,
    };
    this.save(row, Object.keys(fields));
    this.line(old ? 'brought_back' : 'made', id, null, null, { days: wants.days, fields });
  }
  private remove(row: EventRow): void {
    const before: EventData = { days: null, fields: shown_fields(row) };
    if (this.has_copy(row.event_id)) this.save({ ...row, deleted: true }, ['title']);
    else {
      remove_event(this.tx, row.event_id, '');
      // The days that the service still has stay, also without their series.
      for (const day of days_by_themselves(this.tx, row.event_id))
        if (day.deleted || !this.has_copy(row.event_id, day.day))
          remove_event(this.tx, row.event_id, day.day);
    }
    this.line('deleted', row.event_id, null, before, null);
  }
  private change_all(row: EventRow, wants: ChangedFields): void {
    const changed = differences(shown_fields(row), wants);
    const names = Object.keys(changed) as (keyof EventFields)[];
    if (!names.length && !this.service) return;
    const next = with_fields(row, changed);
    const is_series = row.fields.rule.length > 0;
    // The service tells of each of these days by itself.
    if (is_series && !this.service && names.length) this.change_their_days(row, next, changed);
    const stale = names.includes('when') || names.includes('rule') || this.service !== null;
    this.save({ ...next, their_days: stale ? null : next.their_days }, names);
    this.changed_line(row, null, is_series ? 'whole_series' : null, changed);
  }
  private change_day(row: EventRow, wanted: ChangedFields | null): void {
    const wants = wanted && { ...wanted };
    // The rule belongs to the series.
    if (wants && !this.service) delete wants.rule;
    if (wants === null) {
      this.save({ ...row, deleted: true }, ['title']);
      const before: EventData = { days: 'only_this', fields: shown_fields(row) };
      return this.line('deleted', row.event_id, row.day, before, null);
    }
    const changed = differences(shown_fields(row), wants);
    const names = Object.keys(changed);
    if (!names.length && !this.service) return;
    this.save(with_fields(row, changed), names);
    this.changed_line(row, row.day, 'only_this', changed);
  }
  private bring_back_day(
    event_id: string,
    day: OriginalStart,
    base: EventRow | undefined,
    wants: EventData,
  ): void {
    const old = event_at(this.tx, event_id, day);
    const from = base ?? old ?? (this.service && new_row(event_id, day, this.service));
    if (!from) this.stop({ is: 'changed_since', now: null });
    const row = with_fields({ ...from!, day, deleted: false, cut_off: false }, wants.fields);
    this.save(row, Object.keys(wants.fields));
    const after: EventData = { days: 'only_this', fields: shown_fields(row) };
    this.line(old ? 'brought_back' : 'made', event_id, day, null, after);
  }
  /** The day and all after it become a series of their own. Without `wants` they go. */
  private split(series: EventRow, shown: EventRow, wants: ChangedFields | null): void {
    const day = shown.day as OriginalStart;
    const { before, after } = cut(series.fields, day);
    const together = this.change.together ?? `this and following ${this.change.number}`;
    const at = as_start(day);
    const moved = days_by_themselves(this.tx, series.event_id).filter(
      (one) => as_start(one.day) >= at && !one.cut_off,
    );
    if (wants !== null) {
      const { when: new_when, ...others } = wants;
      const start = when_on(series.fields.when, day);
      const fields: EventFields = {
        ...shown_fields(series),
        ...others,
        when: new_when ? first_when(start, shown.fields.when, new_when) : start,
        rule: wants.rule ?? after,
      };
      const id = new_id();
      const row = with_fields(
        { ...series, event_id: id, shared_uid: null, their_days: null, declines: null },
        fields,
      );
      this.save(row, Object.keys(fields));
      for (const one of moved) {
        const name = moved_day(one.day, start, fields.when);
        if (name !== fields_start(fields.when) || one.deleted)
          this.save(
            with_fields(
              { ...one, event_id: id, day: name },
              carried(one, series, differences(shown_fields(series), others)),
            ),
            ['title'],
          );
      }
      this.line('made', id, null, null, { days: 'whole_series', fields }, together);
    }
    for (const one of moved) save_event(this.tx, { ...one, cut_off: true });
    this.change_rule(series, before!, together);
  }
  private change_rule(series: EventRow, rule: readonly string[], together: string): void {
    this.save({ ...with_fields(series, { rule }), their_days: null }, ['rule']);
    this.changed_line(series, null, 'whole_series', { rule }, together);
  }
  /** Google and Outlook cannot move an event into another account, so a new one takes its place. */
  private move_to_account(row: EventRow, wants: ChangedFields, calendar_id: string): void {
    const together = this.change.together ?? `to another account ${this.change.number}`;
    const { account_id } = calendar_of(this.tx, calendar_id)!;
    const id = new_id();
    const fields: EventFields = { ...shown_fields(row), ...wants, calendar_id };
    const place = { account_id, calendar_ids: [calendar_id], shared_uid: null, facts: NO_FACTS };
    this.save(
      with_fields({ ...row, event_id: id, ...place, declines: null, their_days: null }, fields),
      Object.keys(fields),
    );
    for (const one of days_by_themselves(this.tx, row.event_id))
      this.save({ ...one, event_id: id, ...place }, ['title']);
    const days = row.fields.rule.length > 0 ? 'whole_series' : null;
    this.line('made', id, null, null, { days, fields }, together);
    this.save({ ...row, deleted: true }, ['title']);
    const before: EventData = { days, fields: shown_fields(row) };
    this.line('deleted', row.event_id, null, before, null, together);
  }
  /** A day that somebody changed keeps its own fields, and takes the others from the series. */
  private change_their_days(row: EventRow, next: EventRow, changed: ChangedFields): void {
    const { service } = account_on(this.tx, row.account_id)!;
    const drops = service_facts(service).cannot.includes('keep_changed_days');
    const is_moved = changed.when !== undefined || changed.rule !== undefined;
    const last = next.fields.rule
      .filter((line) => /^RRULE/i.test(line))
      .map((line) => parts_of(line).get('UNTIL'))
      .map((until) => (until === undefined ? null : until_of(until, next.fields.when)))[0];
    const days = days_by_themselves(this.tx, row.event_id);
    if (is_moved) for (const one of days) remove_event(this.tx, one.event_id, one.day);
    for (const one of days) {
      if (is_moved && drops) continue;
      const day = changed.when ? moved_day(one.day, row.fields.when, changed.when) : one.day;
      const is_back = one.cut_off && changed.rule !== undefined && (!last || as_start(day) <= last);
      this.save(
        with_fields({ ...one, day, cut_off: one.cut_off && !is_back }, carried(one, row, changed)),
        one.deleted ? [] : Object.keys(changed),
      );
    }
  }

  // ---- Helpers ----------------------------------------------------------------------------------

  private save(row: EventRow, names: readonly string[]): void {
    this.ids.add(row.event_id);
    if (this.service) {
      const declines = is_declining(row) ? row.declines : null;
      return save_event(this.tx, { ...row, ...this.service.row, declines });
    }
    const goes_out = names.some((name) => name !== 'colour_here');
    save_event(this.tx, {
      ...row,
      declines: this.declines(row, names),
      ...(goes_out && { state: 'on_its_way', state_why: null, refused_change: null }),
    });
  }
  /** Outlook cannot decline by itself. The last change that set the declining is the one to follow. */
  private declines(row: EventRow, names: readonly string[]): EventRow['declines'] {
    if (!is_declining(row)) return null;
    const { service } = account_on(this.tx, row.account_id)!;
    if (!service_facts(service).cannot.includes('decline_while_away')) return null;
    return names.includes('kind') || names.includes('when')
      ? { act: this.act.id, number: this.change.number }
      : row.declines;
  }
  private changed_line(
    row: EventRow,
    day: OriginalStart | null,
    days: SeriesDays | null,
    changed: ChangedFields,
    together?: string,
  ): void {
    const names = Object.keys(changed) as (keyof EventFields)[];
    if (!names.length) return;
    const old = shown_fields(row);
    const before = Object.fromEntries(names.map((name) => [name, old[name]])) as ChangedFields;
    const is_moved = names.every((name) => name === 'when' || name === 'calendar_id');
    const what = is_moved ? 'moved' : 'changed';
    this.line(
      what,
      row.event_id,
      day,
      { days, fields: before },
      { days, fields: changed },
      together,
    );
  }
  private line(
    what: Line['what'],
    id: string,
    part: OriginalStart | null,
    before: EventData | null,
    after: EventData | null,
    together = this.change.together,
  ): void {
    const names = Object.keys((after ?? before)!.fields);
    const goes_out = !this.service && names.some((name) => name !== 'colour_here');
    const about: EventAbout<About> = { kind: 'event', id, field: null, part };
    this.lines.push({
      ...{ change: this.change.number, what, about: [about], before, after },
      ...(together !== undefined && { together }),
      ...(goes_out && { goes_out: { in_seconds: 0 } }),
    });
  }
  private compare(row: EventRow, saw: ChangedFields): void {
    const now = shown_fields(row);
    const names = Object.keys(saw) as (keyof EventFields)[];
    if (!names.every((name) => same(now[name], saw[name])))
      this.stop({ is: 'changed_since', now: this.now(row, row.day ? 'only_this' : null) });
  }
  private now(row: EventRow, days: SeriesDays | null = null): EventData {
    return { days, fields: shown_fields(row) };
  }
  /** A day that only the rule gives has no row yet. */
  private of_rule(
    series: EventRow | undefined,
    day: OriginalStart,
    row: EventRow | undefined,
  ): EventRow | undefined {
    if (!series || row) return undefined;
    const when = when_on(series.fields.when, day);
    const at = as_start(day);
    const range = { from: add_seconds(at, -1), until: add_seconds(at, 1) };
    const found = days_of({ ...series_of(series, []), theirs: null }, range, 'UTC');
    const theirs = series.their_days?.days.find((one) => one.day === day);
    if (!theirs && !found.some((one) => one.day === day)) return undefined;
    return virtual_day(series, theirs?.when ?? when, day);
  }
  private first_day(series: EventRow): OriginalStart | null {
    return cut(series.fields, this.change.about[0]!.part!).before === null
      ? this.change.about[0]!.part!
      : null;
  }
  private has_copy(event_id: string, day = ''): boolean {
    return copies_where(this.tx, 'event_id=? AND day=? AND deleted=0', [event_id, day]).length > 0;
  }
  private is_other_account(row: EventRow, calendar_id: string): boolean {
    const calendar = calendar_of(this.tx, calendar_id);
    if (!calendar) this.stop(refused('This calendar is not there any more.'));
    return !this.service && calendar!.account_id !== row.account_id;
  }
}

export const USUAL_FIELDS = {
  ...{ rule: [], place: '', notes: '', call: null, guests: [], kind: { is: 'normal' } },
  guests_can: { change: false, invite: true, see_guests: true },
  ...{ reminders: { are: 'usual' }, busy: true, visibility: 'default', my_answer: null },
  colour_here: null,
} as const satisfies ChangedFields;
const is_declining = ({ deleted, fields: { kind } }: EventRow): boolean =>
  !deleted && kind.is === 'out_of_office' && kind.declines !== 'none';
function differences(now: EventFields, wants: ChangedFields): ChangedFields {
  const names = Object.keys(wants) as (keyof EventFields)[];
  return Object.fromEntries(
    names.filter((name) => !same(now[name], wants[name])).map((name) => [name, wants[name]]),
  ) as ChangedFields;
}
function with_fields(row: EventRow, changed: ChangedFields): EventRow {
  const { calendar_id, colour_here, ...fields } = changed;
  return {
    ...row,
    calendar_ids:
      calendar_id === undefined || calendar_id === row.calendar_ids[0]
        ? row.calendar_ids
        : [calendar_id, ...row.calendar_ids.slice(1).filter((id) => id !== calendar_id)],
    colour_here: colour_here === undefined ? row.colour_here : colour_here,
    fields: { ...row.fields, ...fields },
  };
}
/** What a changed day takes over from a change of its series. */
function carried(day: EventRow, series: EventRow, changed: ChangedFields): ChangedFields {
  const [own, old] = [shown_fields(day), shown_fields(series)];
  return Object.fromEntries(
    Object.entries(changed).filter(
      ([name]) =>
        name !== 'when' &&
        name !== 'rule' &&
        same(own[name as keyof EventFields], old[name as keyof EventFields]),
    ),
  ) as ChangedFields;
}
/** A day as the series gives it. It has no rule of its own, and it starts with the color of the series. */
export function virtual_day(series: EventRow, when: When, day: OriginalStart): EventRow {
  return {
    ...series,
    ...{ day, cut_off: false, deleted: false, their_days: null, declines: null },
    fields: { ...series.fields, when, rule: [] },
  };
}
/** A screen shows the rule of the series also on each of its days. */
export const with_rule = (day: EventRow, series: EventRow): EventRow => ({
  ...day,
  fields: { ...day.fields, rule: series.fields.rule },
});
const new_row = (event_id: string, day: OriginalStart | '', { row }: FromService): EventRow => ({
  ...{ event_id, day, ...row, deleted: false, cut_off: false, colour_here: null },
  ...{ state: 'saved', state_why: null, refused_change: null, declines: null, their_days: null },
  fields: {} as FieldsInService,
});
const fields_start = (when: When): OriginalStart =>
  when.is === 'times' ? when.start.at : when.first;
/** A person moved one day and means all of them: the first day moves by the same days and clock. */
function first_when(first: When, day: When, wanted: When): When {
  const moved = moved_day(fields_start(first), day, wanted);
  return when_on(wanted, wanted.is === 'whole_days' ? moved.slice(0, 10) : moved);
}
