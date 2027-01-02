/**
 * Puts what a service says into the copy. It saves what the service has, compares it with what the
 * home shows, and hands only real differences on as changes. A field that still waits to go out
 * stays as the person set it.
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type {
  ChangedFields,
  EventData,
  FieldsInService,
  OriginalStart,
  When,
} from '../../shared/calendar.ts';
import type { Act, By } from '../../things/index.ts';
import type { AccountRow, CalendarRow } from '../data/accounts.ts';
import { calendars_of, service_facts } from '../data/accounts.ts';
import {
  copies_where,
  days_by_themselves,
  event_at,
  events_where,
  NO_FACTS,
  remove_copy,
  remove_event,
  save_copy,
  save_event,
  series_of,
  shown_fields,
  with_revision,
} from '../data/events.ts';
import type { CopyRow, EventRow, ServiceFacts } from '../data/events.ts';
import { keep_id, known_id, new_id } from '../data/ids.ts';
import type { OutsideName } from '../data/ids.ts';
import { can_reach, SERVICE_NAMES } from '../logic/rights.ts';
import { as_start, check_rule, days_of, when_on } from '../logic/series.ts';
import { add_days, add_seconds, meets, range_of_days, widest_range } from '../logic/times.ts';
import type { Found, Mark, OutsideEvent, ServiceEvent } from '../services/contracts.ts';
import { as_reading, SERVICE_FIELDS, USUAL_FIELDS, virtual_day, WRITER } from '../write.ts';
import type { Apply } from '../without_record.ts';
import type { EventChange, FromService } from '../write.ts';

/** Who made what this reading finds. */
export interface Cause {
  readonly by: By;
  /** What an agent changed, by its outside id. Empty: all that is new in this reading. */
  readonly outside_event_ids: readonly string[];
}
export interface TakeInOptions {
  /** The last step of the shared record. It calls `write` of the calendar. */
  readonly apply: Apply;
  readonly account: AccountRow;
  /** An event is a part of the first import until its calendar was read as a whole. */
  readonly calendar: CalendarRow;
  readonly now: string;
  readonly causes: readonly Cause[];
  /** What comes in because somebody looked at far dates is one act, and no news. */
  readonly far_act: FarAct | null;
}
export interface FarAct {
  readonly id: string;
  /** How many changes it has until now. */
  count: number;
}
/** All of the first import is one act, and this is its last write. */
export function end_import(tx: TransactionSql, account: AccountRow, apply: Apply): void {
  apply(tx, { id: account.import_act!, by: by_service(account) }, []);
  tx.run('UPDATE calendar_accounts SET import_act=NULL, import_number=0 WHERE account_id=?', [
    account.account_id,
  ]);
}
export function end_far_act(
  tx: TransactionSql,
  account: AccountRow,
  act: FarAct,
  apply: Apply,
): void {
  if (act.count) apply(tx, { id: act.id, by: by_service(account) }, []);
}
const by_service = ({ service }: AccountRow): By => ({
  who: { kind: 'outside', service: SERVICE_NAMES[service_facts(service).service] },
  for_whom: null,
});
/** The same name as in `calendar_copies`, in one text. */
export const copy_key = (outside_event_id: string, day: string | null): string =>
  `${outside_event_id}\n${day ?? ''}`;

export class TakeIn {
  private readonly tx: TransactionSql;
  private readonly options: TakeInOptions;
  private import_number: number;
  /** A series went and left changed days, so only a complete reading can say if they are there. */
  needs_complete = false;
  /** What could not be taken in, with its version. */
  readonly broken = new Map<string, string | null>();
  constructor(tx: TransactionSql, options: TakeInOptions) {
    this.tx = tx;
    this.options = options;
    this.import_number = options.account.import_number;
  }

  take(found: readonly Found[]): void {
    with_revision(this.tx, () => {
      for (const one of found) this.take_one(one);
      if (this.import_number !== this.options.account.import_number)
        this.tx.run('UPDATE calendar_accounts SET import_number=? WHERE account_id=?', [
          this.import_number,
          this.options.account.account_id,
        ]);
    });
  }
  /** One broken event must not stop a calendar. It stays out, and the calendar counts it. */
  private take_one(found: Found): void {
    const { event_id, day } = 'outside' in found ? found.outside : found.event.outside;
    const place = [this.options.calendar.calendar_id, event_id, day ?? ''];
    const readable = (): void => {
      this.tx.run(
        'DELETE FROM calendar_left_out WHERE calendar_id=? AND outside_event_id=? AND day=?',
        place,
      );
    };
    let why: string;
    if (found.is === 'unreadable') why = found.why;
    else
      try {
        this.tx.savepoint(() => this.take_readable(found));
        return readable();
      } catch (error) {
        why = `The home cannot read it: ${error instanceof Error ? error.message : String(error)}`;
        this.broken.set(copy_key(event_id, day), version_of(found));
        console.error('a calendar event was left out', this.options.calendar.calendar_id, error);
      }
    const known = this.tx.get<{ why: string }>(
      'SELECT why FROM calendar_left_out WHERE calendar_id=? AND outside_event_id=? AND day=?',
      place,
    );
    if (known?.why !== why)
      this.tx.run('INSERT OR REPLACE INTO calendar_left_out VALUES (?,?,?,?,?)', [
        ...place,
        why,
        this.options.now,
      ]);
  }
  private take_readable(found: Exclude<Found, { is: 'unreadable' }>): void {
    if (found.is === 'deleted') return this.take_deleted(found.outside);
    this.take_event(found.event);
    if (found.is === 'event') return;
    const { event_id } = found.event.outside;
    for (const day of found.changed) this.take_event(day);
    for (const day of found.deleted) this.take_deleted({ ...found.event.outside, day });
    const told = new Set([...found.changed.map(({ outside }) => outside.day), ...found.deleted]);
    for (const copy of this.copies(event_id))
      if (copy.day && !told.has(copy.day)) this.release(copy);
  }

  // ---- An event ---------------------------------------------------------------------------------

  private take_event(event: ServiceEvent): void {
    const { outside, version, raw } = event;
    const day = outside.day ?? '';
    const old = this.copies(outside.event_id).find((one) => one.day === day);
    if (old && !old.deleted && old.version === version) return;
    if (event.rule.length) check_rule(event);
    const event_id = this.id_of(event);
    const before = this.main_copy(event_id, day);
    const copy: CopyRow = {
      ...{ calendar_id: this.options.calendar.calendar_id, outside_event_id: outside.event_id },
      ...{ day, event_id, deleted: false, version },
      ...split_event(event),
    };
    save_copy(this.tx, copy, raw);
    this.show(event_id, day, before?.fields ?? null, outside.event_id, event);
  }
  /** `base` is what the service had before, so a field that differs from it waits to go out. */
  private show(
    event_id: string,
    day: string,
    base: FieldsInService | null,
    outside_event_id: string,
    event: Pick<ServiceEvent, 'shared_uid' | 'day_alone'> | null = null,
  ): void {
    const copies = this.copies_of(event_id, day);
    const shown = event_at(this.tx, event_id, day);
    const main = this.main_copy(event_id, day, shown?.calendar_ids[0])!;
    const row: FromService['row'] = {
      account_id: this.options.account.account_id,
      calendar_ids: [
        main.calendar_id,
        ...copies.map((one) => one.calendar_id).filter((id) => id !== main.calendar_id),
      ],
      shared_uid: event ? event.shared_uid : (shown?.shared_uid ?? null),
      day_alone: event ? event.day_alone : (shown?.day_alone ?? null),
      facts: main.facts!,
    };
    const waits = shown && (shown.deleted || shown.cut_off) && base !== null;
    if (waits) return save_event(this.tx, { ...shown, ...row });
    const is_there = shown !== undefined && !shown.deleted;
    const wants: Record<string, unknown> = {};
    for (const name of SERVICE_FIELDS) {
      const mine = shown?.fields[name];
      const is_waiting = is_there && base !== null && !isDeepStrictEqual(mine, base[name]);
      if (!is_there || (!is_waiting && !isDeepStrictEqual(mine, main.fields![name])))
        wants[name] = main.fields![name];
    }
    if (!is_there || shown.calendar_ids[0] !== main.calendar_id)
      wants.calendar_id = main.calendar_id;
    const fields = wants as ChangedFields;
    const days = day ? 'only_this' : null;
    const saw: EventData | null = is_there ? { days, fields: picked(shown, fields) } : null;
    const from = { row, outside_event_id };
    this.change(event_id, day, saw, { days, fields }, from);
  }

  // ---- Something that went ------------------------------------------------------------------------

  private take_deleted(outside: OutsideEvent): void {
    const copies = this.copies(outside.event_id);
    const day = outside.day ?? '';
    const old = copies.find((one) => one.day === day);
    if (day) {
      if (old?.deleted) return;
      const event_id = copies[0]?.event_id ?? this.id_of_place(outside) ?? new_id();
      this.keep_place(outside, event_id);
      const copy = { calendar_id: this.options.calendar.calendar_id, day, event_id };
      const without = { version: null, facts: null, fields: null };
      save_copy(
        this.tx,
        { ...copy, ...without, outside_event_id: outside.event_id, deleted: true },
        null,
      );
      return this.hide_day(event_id, day, outside.event_id);
    }
    if (!old) return;
    remove_copy(this.tx, old);
    for (const one of copies) if (one.day && one.deleted) remove_copy(this.tx, one);
    if (copies.some((one) => one.day && !one.deleted)) this.needs_complete = true;
    this.gone_here(old);
  }
  /** Another calendar of the account can still hold the event. */
  private gone_here(old: CopyRow): void {
    const shown = event_at(this.tx, old.event_id, old.day);
    if (!shown) return;
    if (this.copies_of(old.event_id, old.day).length)
      return this.show(old.event_id, old.day, old.fields, old.outside_event_id);
    if (shown.deleted) return this.forget(old.event_id, old.day);
    const days = old.day ? 'only_this' : null;
    const saw: EventData = { days, fields: shown_fields(shown) };
    this.change(old.event_id, old.day, saw, null, {
      row: facts_of(shown),
      outside_event_id: old.outside_event_id,
    });
    if (old.day) remove_event(this.tx, old.event_id, old.day);
  }
  private hide_day(event_id: string, day: string, outside_event_id: string): void {
    // The same series in another calendar of the account can still have the day.
    if (this.copies_of(event_id, day).length) return;
    const shown = event_at(this.tx, event_id, day);
    const series = event_at(this.tx, event_id);
    const row = shown ?? series;
    if (shown?.deleted) return;
    if (!row)
      return save_event(this.tx, {
        ...{ event_id, day, account_id: this.options.account.account_id },
        ...{ calendar_ids: [this.options.calendar.calendar_id], shared_uid: null, day_alone: null },
        ...{ deleted: true, cut_off: false, colour_here: null, state: 'saved', state_why: null },
        ...{ refused_change: null, declines: null, their_days: null },
        facts: NO_FACTS,
        fields: { ...USUAL_FIELDS, title: '', when: start_only(day) },
      });
    const fields = shown ? shown_fields(shown) : null;
    if (fields === null) {
      // The day stood in the rule only, so the row that leaves it out is new.
      const virtual = virtual_day(series!, when_on(series!.fields.when, day), day);
      if (this.has_day(series!, day)) save_event(this.tx, virtual);
      else return save_event(this.tx, { ...virtual, deleted: true });
    }
    const saw: EventData = {
      days: 'only_this',
      fields: shown_fields(event_at(this.tx, event_id, day)!),
    };
    this.change(event_id, day, saw, null, { row: facts_of(row), outside_event_id });
  }
  /** The day follows its series again. */
  private release(copy: CopyRow): void {
    remove_copy(this.tx, copy);
    if (this.copies_of(copy.event_id, copy.day).length) return;
    const shown = event_at(this.tx, copy.event_id, copy.day);
    const series = event_at(this.tx, copy.event_id);
    if (!shown) return;
    if (!series) return this.gone_here(copy);
    const row = facts_of(series);
    const virtual = virtual_day(series, when_on(series.fields.when, copy.day), copy.day);
    if (this.has_day(series, copy.day)) {
      const fields = shown_fields(virtual);
      const saw: EventData | null = shown.deleted
        ? null
        : { days: 'only_this', fields: shown_fields(shown) };
      const from = { row, outside_event_id: copy.outside_event_id };
      this.change(copy.event_id, copy.day, saw, { days: 'only_this', fields }, from);
    }
    remove_event(this.tx, copy.event_id, copy.day);
  }
  private has_day(series: EventRow, day: string): boolean {
    const at = as_start(day);
    const range = { from: add_seconds(at, -1), until: add_seconds(at, 1) };
    return days_of(series_of(series, []), range, 'UTC').some((one) => one.day === day);
  }
  private forget(event_id: string, day: string): void {
    remove_event(this.tx, event_id, day);
    if (day) return;
    for (const one of days_by_themselves(this.tx, event_id))
      if (!this.copies_of(event_id, one.day).length) remove_event(this.tx, event_id, one.day);
  }
  /**
   * After a complete reading: what did not come is gone. An event outside the dates of the mark
   * proves nothing by that.
   */
  take_missing(copies: readonly CopyRow[]): void {
    with_revision(this.tx, () => {
      for (const copy of copies) {
        if (copy.day) this.release(copy);
        else this.take_deleted({ ...copy, event_id: copy.outside_event_id, day: null });
      }
    });
  }
  /** All dates of the calendar went, for example because the person cannot see it any more. */
  take_calendar(copies: readonly CopyRow[]): void {
    with_revision(this.tx, () => {
      for (const copy of copies) {
        remove_copy(this.tx, copy);
        this.gone_here(copy);
      }
    });
  }

  // ---- Helpers ----------------------------------------------------------------------------------

  private change(
    event_id: string,
    day: string,
    saw: EventData | null,
    wants: EventData | null,
    { row, outside_event_id }: Pick<FromService, 'row'> & { readonly outside_event_id: string },
  ): void {
    const { account, calendar, causes, far_act } = this.options;
    const import_act = calendar.complete ? null : account.import_act;
    const is_import = import_act !== null || far_act !== null;
    const change: EventChange = {
      number: far_act ? far_act.count++ : import_act ? this.import_number++ : 0,
      writer: WRITER,
      about: [{ kind: 'event', id: event_id, field: null, part: day || null }],
      saw,
      wants,
    };
    const caused = causes.find(
      // The id of one day of a series can be that of the series with an end to it.
      ({ outside_event_ids: ids }) =>
        !ids.length ||
        ids.some((id) => id === outside_event_id || id.startsWith(`${outside_event_id}_`)),
    );
    const act: Act = is_import
      ? { id: far_act?.id ?? import_act!, by: by_service(account), more_comes: true }
      : { id: randomUUID(), by: caused?.by ?? by_service(account) };
    const outside_id = JSON.stringify([account.service, account.account_id, outside_event_id]);
    as_reading({ is_import, row, outside_id }, () => this.options.apply(this.tx, act, [change]));
  }
  private copies(outside_event_id: string): CopyRow[] {
    return copies_where(this.tx, 'calendar_id=? AND outside_event_id=?', [
      this.options.calendar.calendar_id,
      outside_event_id,
    ]);
  }
  private copies_of(event_id: string, day: string): CopyRow[] {
    return copies_where(this.tx, 'event_id=? AND day=? AND deleted=0', [event_id, day]);
  }
  /** The copy in the calendar where the person can do the most. It changes only for a better one. */
  private main_copy(event_id: string, day: string, now?: string): CopyRow | undefined {
    const copies = this.copies_of(event_id, day);
    if (copies.length < 2) return copies[0];
    const calendars = calendars_of(this.tx, this.options.account.account_id);
    const rank = ({ calendar_id, facts }: CopyRow): number => {
      const { fields, position } = calendars.find((one) => one.calendar_id === calendar_id)!;
      return (
        (facts!.details_hidden ? 0 : 1000) +
        (can_reach(fields.access, 'change') ? 500 : 0) +
        (fields.followed ? 0 : 200) +
        (fields.main ? 100 : 0) +
        (calendar_id === now ? 50 : 0) -
        position / 1000
      );
    };
    return copies.toSorted((a, b) => rank(b) - rank(a))[0];
  }

  // ---- Which event is it? -------------------------------------------------------------------------

  private id_of(event: ServiceEvent): string {
    const { outside, shared_uid, day_alone } = event;
    const known = this.copies(outside.event_id)[0]?.event_id;
    const uid: OutsideName | null = shared_uid === null ? null : { uid: shared_uid, day_alone };
    const id =
      known ??
      this.same_meeting(event) ??
      this.id_of_place(outside) ??
      this.free_id(uid) ??
      new_id();
    this.keep_place(outside, id);
    if (uid) keep_id(this.tx, this.options.account, uid, id);
    return id;
  }
  /** The same event in another calendar of this account. */
  private same_meeting({ shared_uid, day_alone }: ServiceEvent): string | null {
    if (shared_uid === null) return null;
    return (
      events_where(this.tx, 'e.shared_uid=? AND e.account_id=?', [
        shared_uid,
        this.options.account.account_id,
      ]).find((one) => one.day_alone === day_alone && this.is_free(one.event_id))?.event_id ?? null
    );
  }
  private id_of_place({ calendar_id, event_id }: OutsideEvent): string | null {
    return this.free_id({ calendar: calendar_id, event: event_id });
  }
  private free_id(name: OutsideName | null): string | null {
    const id = name && known_id(this.tx, this.options.account, name);
    return id && this.is_free(id) ? id : null;
  }
  /** Two events of one calendar are never the same one, also if a service gives both one shared id. */
  private is_free(event_id: string): boolean {
    return !copies_where(this.tx, 'event_id=? AND calendar_id=?', [
      event_id,
      this.options.calendar.calendar_id,
    ]).length;
  }
  private keep_place({ calendar_id, event_id }: OutsideEvent, id: string): void {
    keep_id(this.tx, this.options.account, { calendar: calendar_id, event: event_id }, id);
  }
}

/** All that is known of a deleted day whose series did not come yet. */
const start_only = (day: OriginalStart): When =>
  day.length === 10
    ? { is: 'whole_days', first: day, until: add_days(day, 1) }
    : { is: 'times', start: { at: day, time_zone: null }, end: { at: day, time_zone: null } };
/** False for what the home has already, and for what it could not take in before. */
export function is_news(
  sql: ReadSql,
  calendar_id: string,
  found: Found,
  broken: ReadonlyMap<string, string | null>,
): boolean {
  const { event_id, day } = 'outside' in found ? found.outside : found.event.outside;
  const left_out = sql.get<{ why: string }>(
    'SELECT why FROM calendar_left_out WHERE calendar_id=? AND outside_event_id=? AND day=?',
    [calendar_id, event_id, day ?? ''],
  );
  if (found.is === 'unreadable') return left_out?.why !== found.why;
  if (left_out) return broken.get(copy_key(event_id, day)) !== version_of(found);
  const copies = copies_where(sql, 'calendar_id=? AND outside_event_id=?', [calendar_id, event_id]);
  const has = (event: ServiceEvent): boolean =>
    copies.some(
      (one) =>
        one.day === (event.outside.day ?? '') && !one.deleted && one.version === event.version,
    );
  const is_without = (gone: string): boolean =>
    copies.some((one) => one.day === gone && one.deleted);
  if (found.is === 'event') return !has(found.event);
  if (found.is === 'deleted')
    return day === null ? copies.some((one) => one.day === '') : !is_without(day);
  const told = 1 + found.changed.length + found.deleted.length;
  return !(
    copies.length === told &&
    has(found.event) &&
    found.changed.every(has) &&
    found.deleted.every(is_without)
  );
}
const version_of = (found: Found): string | null => ('event' in found ? found.event.version : null);
const facts_of = ({ account_id, calendar_ids, shared_uid, day_alone, facts }: EventRow) => ({
  ...{ account_id, calendar_ids, shared_uid, day_alone, facts },
});
function picked(row: EventRow, wants: ChangedFields): ChangedFields {
  const now = shown_fields(row);
  const names = Object.keys(wants) as (keyof ChangedFields)[];
  return Object.fromEntries(names.map((name) => [name, now[name]])) as ChangedFields;
}
function split_event(event: ServiceEvent): { facts: ServiceFacts; fields: FieldsInService } {
  const { organizer, guest_list_complete, cancelled, colour_in_service } = event;
  const { details_hidden, made_at, changed_at } = event;
  return {
    facts: {
      ...{ organizer, guest_list_complete, cancelled, colour_in_service },
      ...{ details_hidden, made_at, changed_at },
    },
    fields: Object.fromEntries(
      SERVICE_FIELDS.map((name) => [name, event[name]]),
    ) as unknown as FieldsInService,
  };
}
/** Of the copies that a complete reading did not bring, those that it could have brought. */
export function missing_copies<Copy extends CopyRow & { readonly series: EventRow | null }>(
  unseen: readonly Copy[],
  dates: Mark['dates'],
): Copy[] {
  if (dates === null) return [...unseen];
  const range = range_of_days(dates, 'UTC');
  return unseen.filter((copy) => {
    if (copy.fields === null) {
      const day = copy.day.slice(0, 10);
      return day >= dates.from && day < dates.until;
    }
    if (!copy.day && copy.fields.rule.length && copy.series)
      return days_of({ ...series_of(copy.series, []), theirs: null }, range, 'UTC').length > 0;
    return meets(widest_range(copy.fields.when), range);
  });
}
