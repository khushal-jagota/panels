/**
 * Keeps the copy at home up to date. It asks each calendar on its own times, takes the answer in
 * with many short writes, and says on the screen only what lasted. It starts each work from what
 * the database holds, so it goes on after a stop.
 */
import { randomUUID } from 'node:crypto';
import { setImmediate as next_turn } from 'node:timers/promises';
import type { Database, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { Deferred } from '../../core/deferred.ts';
import type { DayRange } from '../../shared/calendar.ts';
import type { By } from '../../things/index.ts';
import {
  DAYS_IN_ONE_QUESTION,
  EVENTS_IN_ONE_WRITE,
  FAILING_SECONDS,
  LONGEST_WAIT_SECONDS,
  LOOK_MILLISECONDS,
  NEAREST_DAYS,
  ON_SCREEN_SECONDS,
  OTHERWISE_SECONDS,
  SCREEN_LASTS_SECONDS,
  SELDOM_SECONDS,
} from '../configuration.ts';
import type { LookCause } from '../contracts.ts';
import {
  account_on,
  accounts_on,
  calendar_of,
  calendars_of,
  connected_calendars,
  home_time_zone,
  service_facts,
} from '../data/accounts.ts';
import type { AccountRow, CalendarRow } from '../data/accounts.ts';
import { copies_where, event_at, with_revision } from '../data/events.ts';
import { followed_dates, together, without } from '../logic/read_dates.ts';
import { can_reach, SERVICE_NAMES } from '../logic/rights.ts';
import { add_days, day_in, days_apart, instant_text } from '../logic/times.ts';
import { still_imports } from '../reads/setup.ts';
import type { ChangesQuestion, Found, Mark, NotNow, Refused } from '../services/contracts.ts';
import { calendar_services } from '../services/index.ts';
import type { Apply } from '../without_record.ts';
import { is_same_list, save_calendars } from './calendars.ts';
import { compare_days, is_compared } from './compare.ts';
import { CALENDAR, speak_for } from './speak.ts';
import type { CalendarConnections } from './speak.ts';
import { copy_key, end_far_act, end_import, is_news, missing_copies, TakeIn } from './take_in.ts';
import type { Cause, FarAct } from './take_in.ts';

export interface ReadingRuntime {
  readonly database: Database;
  readonly connections: CalendarConnections;
  readonly apply: Apply;
  now_ms(): number;
  /** False while an update or a move of the home runs. */
  can_write(): boolean;
}
/** Long readings beside each other in one account. The short ones have room of their own. */
const LONG_AT_ONCE = 3;
const SHORT_AT_ONCE = 6;

type MissingCopy = ReturnType<typeof missing_copies>[number];
/** What one question to the service came to. */
type Came = { readonly is: 'read' } | { readonly is: 'off' } | NotNow | Refused;
interface Failing {
  readonly since: number;
  readonly count: number;
  readonly wait_until: number;
  /** The service named this time itself, so nobody can ask before it. */
  readonly must_wait: boolean;
  /** In words of the service. Null if it did not answer. */
  readonly why: string | null;
}
/** Dates that the readings of a calendar do not follow, in parts that the service can answer. */
interface FarPart {
  readonly dates: DayRange;
  /** -Infinity while somebody waits for it. */
  read_at: number;
  /** The service refuses these dates. This says nothing of the others. */
  refused: Failing | null;
}
interface FarLook {
  readonly dates: DayRange;
  /** The nearest ones first. */
  readonly parts: readonly FarPart[];
  /** Null if no screen asked. Then the home reads them once, and does not follow them. */
  on_screen_at: number | null;
}
interface CalendarWork {
  read_at: number;
  far: FarLook[];
  far_failing: Failing | null;
  /** New dates are in, and no screen heard it. */
  far_to_tell: boolean;
  /** The two kinds of reading take turns, so a long one does not hold the other up. */
  far_was_last: boolean;
  /** False if the service refused the newest mark, so each reading is a whole one. */
  marks_last: boolean;
  running: 'long' | 'short' | null;
  failing: Failing | null;
  /**
   * Counts before the saved one, because an answer with no news writes nothing, also not its mark.
   * Undefined: the saved one counts. Null: the next reading is a whole one.
   */
  mark: string | null | undefined;
  /** What the home could not take in, with its version. To try the same again changes nothing. */
  readonly broken: Map<string, string | null>;
  /** What far dates have and the home cannot read. A whole reading of the others says nothing of it. */
  readonly far_left_out: Set<string>;
}
/** Somebody asked for a look at once, and waits for it. */
interface Asked {
  readonly cause: Cause | null;
  /** The calendars that were not read since. Null until the list of calendars was read. */
  left: Set<string> | null;
  readonly done: Deferred<void>;
}
interface AccountWork {
  readonly turned_on: string;
  list_read_at: number;
  list_running: boolean;
  list_failing: Failing | null;
  readonly calendars: Map<string, CalendarWork>;
  asked: Asked[];
  /** Agents that change something there now. Their look comes after it, with their name. */
  held: number;
  comparing: boolean;
  compare_at: number;
}

export class Reading {
  private readonly runtime: ReadingRuntime;
  private readonly work = new Map<string, AccountWork>();
  private readonly running = new Set<Promise<void>>();
  private screen_until = 0;
  /** Until then the open windows said themselves which dates they show. */
  private named_until = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private closed = false;
  constructor(runtime: ReadingRuntime) {
    this.runtime = runtime;
  }
  start(): void {
    this.timer = setInterval(() => this.look(), LOOK_MILLISECONDS);
    this.timer.unref();
    this.look();
  }
  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    for (const work of this.work.values()) for (const { done } of work.asked) done.resolve();
    await this.settled();
  }
  async settled(): Promise<void> {
    while (this.running.size) await Promise.all(this.running);
  }

  // ---- What others ask --------------------------------------------------------------------------

  /** A calendar is on a screen. The first word of it asks all accounts at once. */
  on_screen(dates: DayRange | null): void {
    const now = this.runtime.now_ms();
    const was_open = now < this.screen_until;
    this.screen_until = now + SCREEN_LASTS_SECONDS * 1000;
    if (dates) {
      this.named_until = this.screen_until;
      this.look_at_dates(dates, null, true);
    }
    if (was_open) return;
    for (const { account_id } of this.runtime.database.read(accounts_on))
      void this.look_now(account_id, { by: null });
  }
  /**
   * Somebody looks at these dates. What the readings do not follow there is asked at once, and a
   * calendar on a screen goes on to follow them.
   */
  look_at_dates(
    dates: DayRange,
    calendar_ids: readonly string[] | null,
    is_on_screen: boolean,
  ): void {
    const { database, now_ms } = this.runtime;
    const now = now_ms();
    const today = day_in(this.now(), 'UTC');
    const lasts = is_on_screen && now < this.screen_until ? ON_SCREEN_SECONDS : OTHERWISE_SECONDS;
    let is_new = false;
    for (const account of database.read(accounts_on))
      for (const calendar of database.read((sql) => calendars_of(sql, account.account_id))) {
        const { calendar_id, complete, fields } = calendar;
        const followed = followed_dates(calendar);
        if (!complete || followed === null || !can_reach(fields.access, 'busy_times')) continue;
        if (calendar_ids && !calendar_ids.includes(calendar_id)) continue;
        const gaps = without(dates, followed);
        if (!gaps.length) continue;
        const one = this.calendar_work(this.work_of(account), calendar_id);
        const known = one.far.find((other) => is_same_range(other.dates, dates));
        const look: FarLook = known ?? {
          ...{ dates, on_screen_at: null },
          parts: gaps
            .flatMap(parts_of)
            .sort((a, b) => days_between(a, today) - days_between(b, today))
            .map((part) => ({
              ...{ dates: part, refused: null },
              read_at: Math.max(
                -Infinity,
                ...one.far
                  .flatMap(({ parts }) => parts)
                  .filter((other) => !without(part, [other.dates]).length)
                  .map(({ read_at }) => read_at),
              ),
            })),
        };
        if (is_on_screen) look.on_screen_at = now;
        for (const part of look.parts) {
          if (now >= part.read_at + lasts * 1000) part.read_at = -Infinity;
          if (part.read_at === -Infinity) is_new = true;
        }
        one.far = [...one.far.filter((other) => other !== known), look];
        this.forget_looks(one, now);
      }
    if (is_new) this.look();
  }
  /** A window that does not name its dates shows those that a screen asked for last. */
  private newest_look(far: readonly FarLook[], now: number): FarLook | undefined {
    if (now < this.named_until) return undefined;
    return far.findLast(({ on_screen_at }) => on_screen_at !== null);
  }
  /** Of the looks that are read, the home follows only the newest of a screen and the open ones. */
  private forget_looks(one: CalendarWork, now: number): void {
    const newest = this.newest_look(one.far, now);
    one.far = one.far.filter(
      (look) =>
        look === newest ||
        is_open(look, now) ||
        look.parts.some(
          ({ read_at }) => read_at === -Infinity || now < read_at + OTHERWISE_SECONDS * 1000,
        ),
    );
  }
  /** Ends when each calendar of the account was asked once, or could not answer. */
  async look_now(account_id: string, { by, outside_event_ids = [] }: LookCause): Promise<void> {
    const account = this.runtime.database.read((sql) => account_on(sql, account_id));
    if (!account || this.closed) return;
    const done = new Deferred<void>();
    const cause = by && { by, outside_event_ids };
    this.work_of(account).asked.push({ cause, left: null, done });
    this.look();
    await done.promise;
  }
  /** No other look finds the change before the one that knows who made it. */
  async while_agent_acts<T>(
    account_id: string,
    by: By,
    act: () => Promise<{ answer: T; outside_event_ids: readonly string[] }>,
  ): Promise<T> {
    const account = this.runtime.database.read((sql) => account_on(sql, account_id));
    if (!account) return (await act()).answer;
    const work = this.work_of(account);
    work.held++;
    let outside_event_ids: readonly string[] = [];
    try {
      const acted = await act();
      ({ outside_event_ids } = acted);
      return acted.answer;
    } finally {
      work.held--;
      void this.look_now(account_id, { by, outside_event_ids });
    }
  }

  // ---- What is due ------------------------------------------------------------------------------

  private look(): void {
    if (this.closed || !this.runtime.can_write()) return;
    try {
      for (const account of this.accounts_to_read()) this.look_at(account);
    } catch (error) {
      console.error('the calendars could not be looked at', error);
    }
  }
  /** An account whose approval or connection ended has no copy here. */
  private accounts_to_read(): AccountRow[] {
    const { database, connections } = this.runtime;
    const { accounts, connected, approved } = database.read((sql) => {
      const on = accounts_on(sql);
      return {
        accounts: on,
        connected: new Map(connected_calendars(sql).map((one) => [one.account_id, one.state])),
        approved: new Set(
          on
            .map(({ account_id }) => account_id)
            .filter((id) => connections.permissions.built_in_is_approved(sql, id, CALENDAR)),
        ),
      };
    });
    const [there, gone] = [[] as AccountRow[], [] as AccountRow[]];
    for (const one of accounts)
      (connected.has(one.account_id) && approved.has(one.account_id) ? there : gone).push(one);
    if (gone.length)
      database.write((tx) => gone.forEach(({ account_id }) => remove_account(tx, account_id)));
    const ids = new Set(there.map(({ account_id }) => account_id));
    for (const [id, work] of this.work)
      if (!ids.has(id)) {
        for (const { done } of work.asked) done.resolve();
        this.work.delete(id);
      }
    return there.filter((one) => {
      if (connected.get(one.account_id) === 'active') return true;
      const work = this.work_of(one);
      for (const { done } of work.asked.splice(0)) done.resolve();
      return false;
    });
  }
  private work_of({ account_id, turned_on }: AccountRow): AccountWork {
    let work = this.work.get(account_id);
    if (work?.turned_on !== turned_on) {
      for (const { done } of work?.asked ?? []) done.resolve();
      work = {
        ...{ turned_on, list_read_at: -Infinity, list_running: false, list_failing: null },
        ...{ calendars: new Map(), asked: [], held: 0, comparing: false, compare_at: 0 },
      };
      this.work.set(account_id, work);
    }
    return work;
  }
  private calendar_work(work: AccountWork, calendar_id: string): CalendarWork {
    let one = work.calendars.get(calendar_id);
    if (!one) {
      one = {
        ...{ read_at: -Infinity, running: null, failing: null, mark: undefined },
        ...{
          far: [],
          far_failing: null,
          far_to_tell: false,
          far_was_last: false,
          marks_last: true,
        },
        ...{ broken: new Map(), far_left_out: new Set() },
      };
      work.calendars.set(calendar_id, one);
    }
    return one;
  }
  private look_at(account: AccountRow): void {
    const now = this.runtime.now_ms();
    const work = this.work_of(account);
    if (work.held) return;
    const new_question = work.asked.some(({ left }) => left === null);
    if (
      !work.list_running &&
      can_ask(work.list_failing, new_question, now) &&
      (work.list_failing || new_question || now >= work.list_read_at + OTHERWISE_SECONDS * 1000)
    ) {
      work.list_running = true;
      this.run(this.read_list(account, work).finally(() => (work.list_running = false)));
    }
    if (!account.calendars_read) return;
    // Somebody waits for the list, and a look before it would not know who made the changes.
    if (work.list_running && new_question) return;
    const calendars = this.runtime.database
      .read((sql) => calendars_of(sql, account.account_id))
      .filter(({ fields }) => can_reach(fields.access, 'busy_times'))
      .sort((a, b) => order(a) - order(b));
    const nearest_first = calendars.some(
      (one) => needs_nearest(one) && !this.calendar_work(work, one.calendar_id).failing,
    );
    for (const calendar of calendars) {
      const one = this.calendar_work(work, calendar.calendar_id);
      const is_asked = work.asked.some(({ left }) => left?.has(calendar.calendar_id));
      if (one.running) continue;
      const far = calendar.complete ? this.far_due(one, now) : undefined;
      const is_due =
        can_ask(one.failing, is_asked, now) &&
        (one.failing !== null || is_asked || this.is_due(calendar, one, now)) &&
        !(nearest_first && !calendar.complete && !needs_nearest(calendar));
      if (!far && !is_due) continue;
      const takes_far = far && (!is_due || (!is_asked && !one.far_was_last));
      const has_mark = calendar.complete && mark_of(calendar, one) !== null && one.marks_last;
      const size = !takes_far && has_mark ? 'short' : 'long';
      const same = [...work.calendars.values()].filter(({ running }) => running === size);
      if (same.length >= (size === 'long' ? LONG_AT_ONCE : SHORT_AT_ONCE)) continue;
      one.running = size;
      one.far_was_last = Boolean(takes_far);
      this.run(
        (takes_far
          ? this.read_far(account, work, calendar, one, far)
          : this.read_calendar(account, work, calendar, one)
        ).finally(() => (one.running = null)),
      );
    }
    if (work.comparing || now < work.compare_at) return;
    const zone = this.runtime.database.read((sql) => home_time_zone(sql, account.person_id));
    if (calendars.every((one) => is_compared(one, now, zone))) return;
    work.comparing = true;
    this.run(
      compare_days(this.comparing(account, work), calendars, zone).finally(() => {
        work.comparing = false;
        // It can have stopped before its end, because the service did not answer.
        work.compare_at = this.runtime.now_ms() + LONGEST_WAIT_SECONDS * 1000;
      }),
    );
  }
  private is_due(calendar: CalendarRow, one: CalendarWork, now: number): boolean {
    if (!calendar.complete) return true;
    const seconds =
      calendar.fields.holds !== 'events'
        ? SELDOM_SECONDS
        : now < this.screen_until
          ? ON_SCREEN_SECONDS
          : OTHERWISE_SECONDS;
    return now >= one.read_at + seconds * 1000;
  }
  /** The one that waited longest. */
  private far_due({ far, far_failing }: CalendarWork, now: number): FarPart | undefined {
    if (!can_ask(far_failing, false, now)) return undefined;
    const newest = this.newest_look(far, now);
    const screen_is_open = now < this.screen_until;
    let due: FarPart | undefined;
    for (const look of far.toReversed()) {
      const is_visible = screen_is_open && (look === newest || is_open(look, now));
      const seconds = is_visible
        ? ON_SCREEN_SECONDS
        : look === newest
          ? OTHERWISE_SECONDS
          : Infinity;
      for (const part of look.parts)
        if (
          can_ask(part.refused, false, now) &&
          (part.read_at === -Infinity || now >= part.read_at + seconds * 1000) &&
          (!due || part.read_at < due.read_at)
        )
          due = part;
    }
    return due;
  }
  private run(work: Promise<void>): void {
    const one: Promise<void> = work
      .catch((error: unknown) => console.error('a calendar could not be read', error))
      .finally(() => {
        this.running.delete(one);
        // The next part waits for no tick of the clock.
        this.look();
      });
    this.running.add(one);
  }

  // ---- One calendar -----------------------------------------------------------------------------

  private async read_list(account: AccountRow, work: AccountWork): Promise<void> {
    const asked = [...work.asked];
    const service = calendar_services.get(account.service)!;
    const speak = speak_for(this.runtime.connections, account);
    const answer = await service.calendars(speak).catch(no_answer);
    if (answer.is === 'done') {
      const same = this.runtime.database.read((sql) =>
        is_same_list(sql, account, answer.calendars),
      );
      const lost = same
        ? []
        : this.write(account, (tx, row) => save_calendars(tx, row, answer.calendars));
      if (lost === OFF) return;
      const there = new Set(answer.calendars.map(({ outside_id }) => outside_id));
      for (const one of lost) await this.clear(account, one, there.has(one.outside_id));
      work.list_read_at = this.runtime.now_ms();
      work.list_failing = null;
    } else work.list_failing = this.failed(work.list_failing, answer);
    const left = this.runtime.database
      .read((sql) => calendars_of(sql, account.account_id))
      .filter(({ fields }) => can_reach(fields.access, 'busy_times') && fields.holds === 'events')
      .map(({ calendar_id }) => calendar_id);
    for (const one of asked)
      if (one.left === null) {
        one.left = new Set(left);
        this.answer_asked(work, one);
      }
    this.show_failing(account, work);
    this.finish_import(account);
  }
  private async read_calendar(
    account: AccountRow,
    work: AccountWork,
    calendar: CalendarRow,
    one: CalendarWork,
  ): Promise<void> {
    const { calendar_id } = calendar;
    const asked = work.asked.filter(({ left }) => left?.has(calendar_id));
    const causes = asked.map(({ cause }) => cause).filter((cause) => cause !== null);
    const came = needs_nearest(calendar)
      ? await this.read_nearest(account, calendar, one)
      : await this.read_changes(account, calendar, one, causes);
    if (came.is === 'read') {
      one.failing = null;
      // The first import has a second part, which is due at once.
      one.read_at = this.runtime.now_ms();
    } else if (came.is !== 'off') one.failing = this.failed(one.failing, came);
    for (const waits of asked) {
      waits.left?.delete(calendar_id);
      this.answer_asked(work, waits);
    }
    this.show_failing(account, work);
    this.finish_import(account);
  }
  /** Dates that no mark follows. What did not come is asked for by itself before it goes. */
  private async read_far(
    account: AccountRow,
    work: AccountWork,
    calendar: CalendarRow,
    one: CalendarWork,
    far: FarPart,
  ): Promise<void> {
    const came = await this.take_far(account, calendar, one, far.dates);
    const now = this.runtime.now_ms();
    if (came.is === 'refused') {
      console.error('a calendar service refused dates', calendar.calendar_id, came.why);
      far.refused = this.failed(far.refused, came);
    } else if (came.is !== 'off' && came.is !== 'read')
      one.far_failing = this.failed(one.far_failing, came);
    if (came.is !== 'read') return;
    one.far_failing = null;
    for (const { parts } of one.far)
      for (const part of parts)
        if (!without(part.dates, [far.dates]).length) [part.read_at, part.refused] = [now, null];
    this.forget_looks(one, now);
    this.note_far_read(account, calendar, one, far.dates);
  }
  /** The open screens hear of it once, when all the dates of one look are there. */
  private note_far_read(
    account: AccountRow,
    { calendar_id }: CalendarRow,
    one: CalendarWork,
    dates: DayRange,
  ): void {
    const now = this.runtime.database.read((sql) => calendar_of(sql, calendar_id));
    const is_first = now !== undefined && without(dates, now.read_once).length > 0;
    if (is_first) one.far_to_tell = true;
    const is_ready = one.far.some(
      ({ parts }) =>
        parts.some((part) => is_same_range(part.dates, dates)) &&
        !parts.some(({ read_at, refused }) => read_at === -Infinity && !refused),
    );
    const tells = one.far_to_tell && is_ready;
    if (!is_first && !tells) return;
    const save = (tx: TransactionSql): void => {
      const row = calendar_of(tx, calendar_id);
      if (row) save_read_once(tx, row, [dates]);
    };
    if (tells) this.write(account, (tx) => with_revision(tx, () => save(tx)));
    else this.write(account, save, 'silent');
    if (tells) one.far_to_tell = false;
  }
  private async take_far(
    account: AccountRow,
    calendar: CalendarRow,
    one: CalendarWork,
    dates: DayRange,
  ): Promise<Came> {
    const act: FarAct = { id: randomUUID(), count: 0 };
    const answer = await this.take_all(account, calendar, one, { is: 'dates', dates }, [], act);
    const came =
      answer.is === 'complete'
        ? await this.take_far_missing(account, calendar, answer.seen, dates, act)
        : answer.is === 'mark_too_old'
          ? LATER
          : answer;
    if (!act.count) return came;
    const ended = this.write(account, (tx, row) => end_far_act(tx, row, act, this.runtime.apply));
    return ended === OFF ? { is: 'off' } : came;
  }
  /** Each event that did not come is asked for by itself, because it can have moved. */
  private async take_far_missing(
    account: AccountRow,
    calendar: CalendarRow,
    seen: ReadonlySet<string>,
    dates: DayRange,
    act: FarAct,
  ): Promise<Came> {
    const { calendar_id, outside_id } = calendar;
    const followed = followed_dates(calendar) ?? [];
    const missing = this.missing(calendar_id, seen, dates).filter(
      (copy) => !followed.some((range) => missing_copies([copy], range).length),
    );
    const service = calendar_services.get(account.service)!;
    for (const copy of missing) {
      const outside = {
        calendar_id: outside_id,
        ...{ event_id: copy.outside_event_id, day: copy.day || null },
      };
      const found = await service
        .find(speak_for(this.runtime.connections, account), outside)
        .catch(no_answer);
      if (this.closed) return { is: 'off' };
      if (found.is === 'signed_out' || found.is === 'try_later') return found;
      if (found.is === 'cannot_tell') continue;
      const taken = this.take(
        ...[account, calendar_id, [] as Cause[]],
        (into) => (found.is === 'no' ? into.take_missing([copy]) : into.take([found.now])),
        act,
      );
      if (taken === OFF) return { is: 'off' };
    }
    return { is: 'read' };
  }
  private answer_asked(work: AccountWork, one: Asked): void {
    if (one.left?.size !== 0) return;
    work.asked = work.asked.filter((other) => other !== one);
    one.done.resolve();
  }
  private async read_nearest(
    account: AccountRow,
    calendar: CalendarRow,
    one: CalendarWork,
  ): Promise<Came> {
    const zone = this.runtime.database.read((sql) => home_time_zone(sql, account.person_id));
    const today = day_in(this.now(), zone);
    const dates: DayRange = {
      from: add_days(today, -NEAREST_DAYS.before),
      until: add_days(today, NEAREST_DAYS.after),
    };
    const answer = await this.take_all(account, calendar, one, { is: 'dates', dates }, []);
    if (answer.is !== 'complete') return answer.is === 'mark_too_old' ? LATER : answer;
    const saved = this.write(account, (tx) =>
      with_revision(tx, () =>
        tx.run('UPDATE calendar_calendars SET read_from=?,read_until=? WHERE calendar_id=?', [
          dates.from,
          dates.until,
          calendar.calendar_id,
        ]),
      ),
    );
    return saved === OFF ? { is: 'off' } : { is: 'read' };
  }
  private async read_changes(
    account: AccountRow,
    calendar: CalendarRow,
    one: CalendarWork,
    causes: readonly Cause[],
  ): Promise<Came> {
    const { calendar_id } = calendar;
    const mark = mark_of(calendar, one);
    const what = mark === null ? ({ is: 'everything' } as const) : ({ is: 'since', mark } as const);
    const answer = await this.take_all(account, calendar, one, what, causes);
    if (answer.is === 'mark_too_old') {
      if (what.is === 'everything') return LATER;
      // The saved one stays, because after a start the service only refuses it again.
      [one.mark, one.marks_last] = [null, false];
      return this.read_changes(account, calendar, one, causes);
    }
    if (answer.is !== 'complete') return answer;
    if (answer.mark === null) throw new Error('The service gave no mark with a whole calendar.');
    if (what.is === 'everything')
      return this.end_whole_reading(account, calendar, one, answer.seen, answer.mark);
    one.marks_last = true;
    if (!answer.had_news) {
      one.mark = answer.mark.mark;
      return { is: 'read' };
    }
    const next = answer.needs_complete ? null : answer.mark.mark;
    const saved = this.write(account, (tx) => set_mark(tx, calendar_id, next), 'silent');
    if (saved === OFF) return { is: 'off' };
    one.mark = answer.needs_complete ? null : undefined;
    return answer.needs_complete
      ? this.read_changes(account, calendar, one, causes)
      : { is: 'read' };
  }
  /** Only here does an event go because it did not come. */
  private async end_whole_reading(
    account: AccountRow,
    calendar: CalendarRow,
    one: CalendarWork,
    seen: ReadonlySet<string>,
    mark: Mark,
  ): Promise<Came> {
    const { calendar_id } = calendar;
    const missing = this.missing(calendar_id, seen, mark.dates);
    // A series goes before its days, or each day would first follow the rule again.
    missing.sort((a, b) => (a.day === '' ? 0 : 1) - (b.day === '' ? 0 : 1));
    for (const some of in_parts(missing, () => 1)) {
      const taken = this.take(account, calendar_id, [], (into) => into.take_missing(some));
      if (taken === OFF) return { is: 'off' };
      await next_turn();
    }
    const over = this.runtime.database
      .read((sql) =>
        sql.all<{ outside_event_id: string; day: string }>(
          'SELECT outside_event_id,day FROM calendar_left_out WHERE calendar_id=?',
          [calendar_id],
        ),
      )
      .filter(({ outside_event_id, day }) => {
        const key = copy_key(outside_event_id, day);
        return !seen.has(key) && !one.far_left_out.has(key);
      });
    const [from, until] = [mark.dates?.from ?? null, mark.dates?.until ?? null];
    const is_known =
      calendar.complete && calendar.read_from === from && calendar.read_until === until;
    if (is_known && !over.length) {
      one.mark = mark.mark;
      return { is: 'read' };
    }
    const now = this.runtime.now_ms();
    const saved = this.write(account, (tx) =>
      with_revision(tx, () => {
        for (const { outside_event_id, day } of over)
          tx.run(
            'DELETE FROM calendar_left_out WHERE calendar_id=? AND outside_event_id=? AND day=?',
            [calendar_id, outside_event_id, day],
          );
        tx.run(
          `UPDATE calendar_calendars SET mark=?,complete=1,read_from=?,read_until=?,
             compared_at=coalesce(compared_at,?) WHERE calendar_id=?`,
          [mark.mark, from, until, now, calendar_id],
        );
        // The dates move on with the calendar, and the old ones stay here.
        const before = calendar_of(tx, calendar_id);
        if (before && mark.dates) save_read_once(tx, before, followed_dates(calendar) ?? []);
      }),
    );
    if (saved === OFF) return { is: 'off' };
    one.mark = undefined;
    return { is: 'read' };
  }
  /** The copies with something on these dates that an answer did not bring. */
  private missing(
    calendar_id: string,
    seen: ReadonlySet<string>,
    dates: DayRange | null,
  ): MissingCopy[] {
    return this.runtime.database.read((sql) => {
      const copies = copies_where(sql, 'calendar_id=?', [calendar_id]);
      const unseen = copies.filter((one) => !seen.has(copy_key(one.outside_event_id, one.day)));
      return missing_copies(
        unseen.map((one) => ({ ...one, series: event_at(sql, one.event_id) ?? null })),
        dates,
      );
    });
  }
  /**
   * Asks for all parts of one answer. In the first import each part shows as it comes, and only what
   * went waits for the end. Later all of it waits, so an answer that breaks changes nothing.
   */
  private async take_all(
    account: AccountRow,
    calendar: CalendarRow,
    work: CalendarWork,
    first: ChangesQuestion['what'],
    causes: readonly Cause[],
    far_act: FarAct | null = null,
  ): Promise<
    | {
        is: 'complete';
        mark: Mark | null;
        seen: Set<string>;
        had_news: boolean;
        needs_complete: boolean;
      }
    | { is: 'mark_too_old' }
    | Exclude<Came, { is: 'read' }>
  > {
    const { calendar_id, outside_id, fields } = calendar;
    const service = calendar_services.get(account.service)!;
    const seen = new Set<string>();
    let [had_news, needs_complete] = [false, false];
    let waiting: Found[] = [];
    const take = async (news: readonly Found[]): Promise<boolean> => {
      for (const some of in_parts(news, size_of)) {
        const taken = this.take(
          ...[account, calendar_id, causes],
          (one) => {
            one.take(some);
            return one;
          },
          far_act,
        );
        if (taken === OFF) return false;
        for (const [key, version] of taken.broken) {
          work.broken.set(key, version);
          if (far_act) work.far_left_out.add(key);
        }
        needs_complete ||= taken.needs_complete;
        await next_turn();
      }
      return true;
    };
    for (let what = first; ;) {
      const question: ChangesQuestion = { calendar_id: outside_id, access: fields.access, what };
      const speak = speak_for(this.runtime.connections, account);
      const answer = await service.changed_since(speak, question).catch(no_answer);
      if (this.closed) return { is: 'off' };
      if (answer.is !== 'part' && answer.is !== 'complete') return answer;
      if (first.is !== 'since') for (const one of answer.found) note_seen(seen, one);
      if (far_act)
        for (const one of answer.found)
          if (one.is === 'unreadable') work.far_left_out.add(key_of(one));
      // The database does not know yet what waits, so a later word on the same event is news.
      const touched = new Set(waiting.map((one) => outside_of(one).event_id));
      const news = this.runtime.database.read((sql) =>
        answer.found.filter((one) => {
          const { event_id } = outside_of(one);
          const is_one = touched.has(event_id) || is_news(sql, calendar_id, one, work.broken);
          if (is_one) touched.add(event_id);
          return is_one;
        }),
      );
      had_news ||= news.length > 0;
      if (calendar.complete) waiting.push(...news);
      else {
        const back = new Set(news.map((one) => key_of(one)));
        const went = news.filter(({ is }) => is === 'deleted');
        waiting = [...waiting.filter((one) => !back.has(key_of(one))), ...went];
        if (!(await take(news.filter(({ is }) => is !== 'deleted')))) return { is: 'off' };
      }
      if (answer.is === 'complete') {
        if (!(await take(waiting))) return { is: 'off' };
        return { is: 'complete', mark: answer.mark, seen, had_news, needs_complete };
      }
      what = { is: 'next_part', next: answer.next };
    }
  }
  /** The calendar went, or the account cannot see into it any more. */
  private async clear(
    account: AccountRow,
    { calendar_id }: CalendarRow,
    stays: boolean,
  ): Promise<void> {
    const copies = this.runtime.database.read((sql) =>
      copies_where(sql, 'calendar_id=?', [calendar_id]),
    );
    for (const some of in_parts(copies, () => 1)) {
      if (this.take(account, calendar_id, [], (one) => one.take_calendar(some)) === OFF) return;
      await next_turn();
    }
    this.write(account, (tx) =>
      with_revision(tx, () =>
        stays
          ? tx.run(
              `UPDATE calendar_calendars SET mark=NULL,complete=0,read_from=NULL,read_until=NULL,read_once='[]',
                 not_synced_since=NULL,not_synced_why=NULL WHERE calendar_id=?`,
              [calendar_id],
            )
          : tx.run('DELETE FROM calendar_calendars WHERE calendar_id=?', [calendar_id]),
      ),
    );
  }

  // ---- Writes -----------------------------------------------------------------------------------

  /** A late answer must not bring a copy back that somebody took away. */
  private write<T>(
    { account_id, turned_on }: AccountRow,
    work: (tx: TransactionSql, account: AccountRow) => T,
    changeSignal: 'emit' | 'silent' = 'emit',
  ): T | typeof OFF {
    const { database, connections, can_write } = this.runtime;
    if (this.closed || !can_write()) return OFF;
    return database.write(
      (tx) => {
        const account = account_on(tx, account_id);
        const is_on =
          account?.turned_on === turned_on &&
          connections.permissions.built_in_is_approved(tx, account_id, CALENDAR);
        return is_on ? work(tx, account) : OFF;
      },
      { changeSignal },
    );
  }
  private take<T>(
    account: AccountRow,
    calendar_id: string,
    causes: readonly Cause[],
    work: (take_in: TakeIn) => T,
    far_act: FarAct | null = null,
  ): T | typeof OFF {
    return this.write(account, (tx, row) => {
      const calendar = calendar_of(tx, calendar_id);
      if (!calendar) return OFF;
      return work(
        new TakeIn(tx, {
          apply: this.runtime.apply,
          account: row,
          calendar,
          now: this.now(),
          causes,
          far_act,
        }),
      );
    });
  }
  private finish_import({ account_id }: AccountRow): void {
    const is_over = (sql: ReadSql, account = account_on(sql, account_id)) =>
      account?.import_act != null &&
      account.calendars_read === 1 &&
      !calendars_of(sql, account_id).some(still_imports);
    const account = this.runtime.database.read((sql) => account_on(sql, account_id));
    if (account && this.runtime.database.read((sql) => is_over(sql, account)))
      this.write(
        account,
        (tx, row) =>
          is_over(tx, row) && with_revision(tx, () => end_import(tx, row, this.runtime.apply)),
      );
  }

  // ---- Failures ---------------------------------------------------------------------------------

  private failed(before: Failing | null, came: NotNow | Refused): Failing {
    const now = this.runtime.now_ms();
    const count = (before?.count ?? 0) + 1;
    const asked_to_wait = came.is === 'try_later' ? came.after_seconds : null;
    const wait = Math.min(ON_SCREEN_SECONDS * 2 ** (count - 1), LONGEST_WAIT_SECONDS);
    return {
      since: before?.since ?? now,
      count,
      wait_until: now + (asked_to_wait ?? wait) * 1000,
      must_wait: asked_to_wait !== null,
      why: came.is === 'refused' ? came.why : null,
    };
  }
  /** Says what fails only when it lasts, and only when that changed. */
  private show_failing(account: AccountRow, work: AccountWork): void {
    const now = this.runtime.now_ms();
    const lasts = (one: Failing | null): boolean =>
      one !== null && (one.why !== null || now - one.since >= FAILING_SECONDS * 1000);
    const { account_id } = account;
    const { row, calendars } = this.runtime.database.read((sql) => ({
      row: account_on(sql, account_id),
      calendars: calendars_of(sql, account_id).filter(({ fields }) =>
        can_reach(fields.access, 'busy_times'),
      ),
    }));
    if (!row) return;
    const failing = calendars.map((one) => work.calendars.get(one.calendar_id)?.failing ?? null);
    const no_answers = failing.filter((one) => lasts(one) && one!.why === null);
    const unreached = lasts(work.list_failing)
      ? [work.list_failing!]
      : calendars.length > 0 && no_answers.length === calendars.length
        ? no_answers.filter((one) => one !== null)
        : [];
    const since = (ones: readonly Failing[]): string =>
      instant_text(
        Temporal.Instant.fromEpochMilliseconds(Math.min(...ones.map((one) => one.since))),
      );
    const not_reached = unreached.length ? (row.not_reached_since ?? since(unreached)) : null;
    const service = SERVICE_NAMES[service_facts(account.service).service];
    const states = calendars.map((calendar, index) => {
      const one = failing[index]!;
      const shows = !unreached.length && lasts(one);
      return {
        calendar,
        since: shows ? (calendar.not_synced_since ?? since([one])) : null,
        why: shows ? (one.why ?? `${service} does not answer for this calendar.`) : null,
      };
    });
    const changed = states.filter(
      ({ calendar, since: at, why }) =>
        at !== calendar.not_synced_since || why !== calendar.not_synced_why,
    );
    if (!changed.length && not_reached === row.not_reached_since) return;
    this.write(account, (tx) =>
      with_revision(tx, () => {
        tx.run('UPDATE calendar_accounts SET not_reached_since=? WHERE account_id=?', [
          not_reached,
          account_id,
        ]);
        for (const { calendar, since: at, why } of changed)
          tx.run(
            'UPDATE calendar_calendars SET not_synced_since=?,not_synced_why=? WHERE calendar_id=?',
            [at, why, calendar.calendar_id],
          );
      }),
    );
  }

  private comparing(account: AccountRow, work: AccountWork) {
    return {
      account,
      database: this.runtime.database,
      speak: () => speak_for(this.runtime.connections, account),
      now: () => this.now(),
      is_closed: () => this.closed,
      write: (change: (tx: TransactionSql) => void, signal?: 'silent') =>
        this.write(account, change, signal) !== OFF,
      newest_mark: (calendar_id: string) => work.calendars.get(calendar_id)?.mark ?? null,
      read_whole: (calendar_id: string) => {
        this.calendar_work(work, calendar_id).mark = null;
      },
    };
  }
  private now(): string {
    return instant_text(Temporal.Instant.fromEpochMilliseconds(this.runtime.now_ms()));
  }
}

const OFF = Symbol('the account is off');
const LATER: NotNow = { is: 'try_later', after_seconds: null };
/** A fault in the code of a service must not stop the others. */
function no_answer(error: unknown): NotNow {
  console.error('a calendar service failed', error);
  return LATER;
}
const can_ask = (failing: Failing | null, is_asked: boolean, now: number): boolean =>
  failing === null || now >= failing.wait_until || (is_asked && !failing.must_wait);
const needs_nearest = ({ complete, read_from }: CalendarRow): boolean =>
  !complete && read_from === null;
/** The own calendars come first. */
const order = ({ fields, position }: CalendarRow): number =>
  (fields.main ? 0 : 1000) + (fields.followed ? 1000 : 0) + position;
function parts_of({ from, until }: DayRange): DayRange[] {
  const parts: DayRange[] = [];
  for (let start = from; start < until;) {
    const is_last = days_apart(start, until) <= DAYS_IN_ONE_QUESTION;
    const end = is_last ? until : add_days(start, DAYS_IN_ONE_QUESTION);
    parts.push({ from: start, until: end });
    start = end;
  }
  return parts;
}
const days_between = ({ from, until }: DayRange, day: string): number =>
  day < from ? days_apart(day, from) : day > until ? days_apart(until, day) : 0;
const is_same_range = (one: DayRange, other: DayRange): boolean =>
  one.from === other.from && one.until === other.until;
const is_open = ({ on_screen_at }: FarLook, now: number): boolean =>
  on_screen_at !== null && now < on_screen_at + SCREEN_LASTS_SECONDS * 1000;
const mark_of = (calendar: CalendarRow, one: CalendarWork): string | null =>
  calendar.complete && one.mark !== undefined ? one.mark : calendar.mark;
const outside_of = (found: Found) => ('outside' in found ? found.outside : found.event.outside);
const key_of = (found: Found): string =>
  copy_key(outside_of(found).event_id, outside_of(found).day);
const save_read_once = (
  tx: TransactionSql,
  { calendar_id, read_once }: CalendarRow,
  more: readonly DayRange[],
) =>
  tx.run('UPDATE calendar_calendars SET read_once=? WHERE calendar_id=?', [
    JSON.stringify(together([...read_once, ...more])),
    calendar_id,
  ]);
const set_mark = (tx: TransactionSql, calendar_id: string, mark: string | null) =>
  tx.run('UPDATE calendar_calendars SET mark=? WHERE calendar_id=?', [mark, calendar_id]);
function note_seen(seen: Set<string>, found: Found): void {
  const { event_id, day } = outside_of(found);
  if (found.is === 'deleted' && day === null) return;
  seen.add(copy_key(event_id, day));
  if (found.is !== 'series_with_days') return;
  for (const one of found.changed) seen.add(copy_key(event_id, one.outside.day));
  for (const one of found.deleted) seen.add(copy_key(event_id, one));
}
const size_of = (found: Found): number =>
  found.is === 'series_with_days' ? 1 + found.changed.length + found.deleted.length : 1;
function* in_parts<T>(all: readonly T[], size: (one: T) => number): Generator<T[]> {
  let part: T[] = [];
  let count = 0;
  for (const one of all) {
    part.push(one);
    count += size(one);
    if (count < EVENTS_IN_ONE_WRITE) continue;
    yield part;
    [part, count] = [[], 0];
  }
  if (part.length) yield part;
}
export function new_account(
  tx: TransactionSql,
  account: Pick<AccountRow, 'account_id' | 'person_id' | 'service' | 'outside_person'>,
): void {
  const { account_id, person_id, service, outside_person } = account;
  with_revision(tx, () =>
    tx.run(
      `INSERT OR IGNORE INTO calendar_accounts(account_id,person_id,service,outside_person,turned_on,import_act)
       VALUES (?,?,?,?,?,?)`,
      [account_id, person_id, service, outside_person, randomUUID(), randomUUID()],
    ),
  );
}
/** Takes away our copy. The pairs of ids stay. */
export function remove_account(tx: TransactionSql, account_id: string): void {
  with_revision(tx, () => tx.run('DELETE FROM calendar_accounts WHERE account_id=?', [account_id]));
}
