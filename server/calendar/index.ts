/**
 * The one door of the calendar. The home keeps a copy of all events of the connected calendars, and
 * every screen and agent asks here. `docs/calendar.md` explains it.
 */
import type { AgentActionWatcher } from '../connections/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type {
  BusyPerson,
  BusyTimes,
  DayRange,
  DaysAnswer,
  DaysQuestion,
  EventAnswer,
  EventData,
  EventQuestion,
  FreeTimesAnswer,
  FreeTimesQuestion,
  Instant,
  SetupAnswer,
  SetupChange,
  TimeRange,
} from '../shared/calendar.ts';
import type { Act, By, Viewer, Written } from '../things/index.ts';
import type {
  DateOfEvent,
  EventDay,
  EventFile,
  KnownGuest,
  LookCause,
  SetUpAnswer,
} from './contracts.ts';
import { accounts_on, connected_calendars } from './data/accounts.ts';
import { address_key } from './data/events.ts';
import { free_between } from './logic/free.ts';
import { instant_text, range_of_days } from './logic/times.ts';
import { Reading } from './reading/index.ts';
import type { ReadingRuntime } from './reading/index.ts';
import { speak_for } from './reading/speak.ts';
import { read_busy } from './reads/busy.ts';
import { read_days, read_event, read_event_file } from './reads/events.ts';
import { read_dates, read_guests } from './reads/lists.ts';
import { read_setup } from './reads/setup.ts';
import type { BusyAnswer } from './services/contracts.ts';
import { calendar_services } from './services/index.ts';
import { note_opening, person_of, save_choice } from './set_up.ts';
import { write } from './write.ts';
import type { EventChange } from './write.ts';

export type * from './contracts.ts';
export type { EventAbout, EventChange } from './write.ts';
export { apply_without_record } from './without_record.ts';
/** As plain reads, for a list that another part reads in one go with its own rows. */
export { read_dates, read_guests } from './reads/lists.ts';
export type { CalendarConnections } from './reading/speak.ts';
/** For "Saving", which sends a series to its service. */
export { cut, days_of } from './logic/series.ts';
export type { Cut, Series, SeriesDay } from './logic/series.ts';

export type EventsRuntime = ReadingRuntime;
export class Events {
  private readonly runtime: EventsRuntime;
  private readonly reading: Reading;
  constructor(runtime: EventsRuntime) {
    this.runtime = runtime;
    this.reading = new Reading(runtime);
  }
  start(): void {
    this.reading.start();
  }
  async close(): Promise<void> {
    await this.reading.close();
  }
  async settled(): Promise<void> {
    await this.reading.settled();
  }
  now(): Instant {
    return instant_text(Temporal.Instant.fromEpochMilliseconds(this.runtime.now_ms()));
  }

  // ---- Reads ------------------------------------------------------------------------------------

  days(viewer: Viewer, question: DaysQuestion): DaysAnswer {
    this.look_at(viewer, question);
    return this.read((sql) => read_days(sql, viewer, question, this.now()));
  }
  /**
   * Asks the service for dates that its readings do not follow, which only Outlook has. The answer
   * says that they are not read, and a screen hears when they are in. For a person the home goes on
   * to follow them, because a person asks from a screen.
   */
  look_at(viewer: Viewer, { dates, calendar_ids = null }: Partial<DaysQuestion>): void {
    if (dates) this.reading.look_at_dates(dates, calendar_ids, viewer.kind === 'person');
  }
  /** Without a day, a series gives its day that is nearest to now. */
  event(viewer: Viewer, question: EventQuestion): EventAnswer {
    return this.read((sql) => read_event(sql, viewer, question, this.now()));
  }
  /** Without a day, a series comes as a whole. Null if it is not there. */
  event_file(_viewer: Viewer, question: EventQuestion): EventFile | null {
    return this.read((sql) => read_event_file(sql, question, this.now()));
  }
  setup(viewer: Viewer): SetupAnswer {
    return this.read((sql) => read_setup(sql, viewer));
  }
  /** One answer for each, in the same order. */
  dates_of(viewer: Viewer, asked: readonly EventDay[]): DateOfEvent[] {
    return this.read((sql) => read_dates(sql, viewer, asked, this.now()));
  }
  guests(viewer: Viewer): KnownGuest[] {
    return this.read((sql) => read_guests(sql, viewer, this.now()));
  }
  async free_times(viewer: Viewer, question: FreeTimesQuestion): Promise<FreeTimesAnswer> {
    this.reading.look_at_dates(question.dates, null, false);
    const known = this.read((sql) => read_busy(sql, viewer, question, this.now()));
    const range = range_of_days(question.dates, question.time_zone);
    const asked = question.contact_addresses.filter((address) => !(address in known.people));
    const answers = asked.length ? await this.ask_busy(asked, range) : new Map<string, BusyTimes>();
    const { moves } = known;
    const people = question.contact_addresses.map((contact_address): BusyPerson => {
      const here = known.people[contact_address];
      if (here) return { contact_address, is: 'seen', busy: here };
      const answer = answers.get(contact_address) ?? { is: 'not_read' };
      if (answer.is !== 'seen' || !moves?.guests.includes(address_key(contact_address)))
        return { contact_address, ...answer };
      // The service does not say which event makes them busy, so the time of it must do.
      const busy = answer.busy.filter(
        ({ from, until }) => from !== moves.from || until !== moves.until,
      );
      return { contact_address, is: 'seen', busy };
    });
    const taken = [...known.mine, ...people.flatMap((one) => (one.is === 'seen' ? one.busy : []))];
    return { free: free_between(question, taken, this.now()), people };
  }
  /** Each account can see other people. The one with the same address after the @ comes first. */
  private async ask_busy(
    addresses: readonly string[],
    range: TimeRange,
  ): Promise<ReadonlyMap<string, BusyTimes>> {
    const { connections } = this.runtime;
    const accounts = this.read((sql) => {
      const active = new Set(
        connected_calendars(sql)
          .filter(({ state }) => state === 'active')
          .map(({ account_id }) => account_id),
      );
      return accounts_on(sql).filter(({ account_id }) => active.has(account_id));
    }).map((account) => ({ account, speak: speak_for(connections, account) }));
    const answers = new Map<string, BusyTimes>();
    const end_of = (address: string | null) => address?.split('@').at(-1)?.toLowerCase();
    const near = (own: string | null): number =>
      addresses.filter((address) => end_of(address) === end_of(own)).length;
    accounts.sort((a, b) => near(b.speak.own_address) - near(a.speak.own_address));
    for (const { account, speak } of accounts) {
      const contact_addresses = addresses.filter((one) => answers.get(one)?.is !== 'seen');
      if (!contact_addresses.length) break;
      const answer = await calendar_services
        .get(account.service)!
        .busy(speak, { contact_addresses, range })
        .catch((error: unknown): BusyAnswer => {
          console.error('a calendar service could not say who is busy', error);
          return { is: 'try_later', after_seconds: null };
        });
      for (const address of contact_addresses) {
        const one: BusyTimes =
          answer.is === 'done'
            ? (answer.people.get(address) ?? { is: 'cannot_see' })
            : { is: 'not_read' };
        // "Did not answer" says more than "cannot see", because a second try can help.
        if (one.is !== 'cannot_see' || !answers.has(address)) answers.set(address, one);
      }
    }
    return answers;
  }

  // ---- Changes ----------------------------------------------------------------------------------

  /** Runs inside a write that is open already. It is `write` of the writer of events. */
  write(tx: TransactionSql, act: Act, changes: readonly EventChange[]): Written<EventData> {
    return write(tx, act, changes);
  }
  set_up(by: By, change: SetupChange): SetUpAnswer {
    const { database, connections } = this.runtime;
    const answer = database.write((tx) => save_choice(tx, connections, by, change));
    if (answer.is === 'done' && change.is === 'account_on' && change.on)
      void this.look_now(change.account_id, { by: null });
    return answer;
  }
  /**
   * An open calendar says so each minute, with the dates that it shows. The first opening of all is
   * the yes of this person.
   */
  opened(by: By, dates: DayRange | null = null): void {
    const person_id = person_of(by);
    if (by.who.kind !== 'person' || person_id === null) return;
    const { database, connections, now_ms } = this.runtime;
    const is_new = this.read(
      (sql) =>
        !sql.get('SELECT 1 FROM calendar_people WHERE person_id=? AND opened_at IS NOT NULL', [
          person_id,
        ]),
    );
    if (is_new)
      database.write((tx) => note_opening(tx, connections, person_id, Math.trunc(now_ms() / 1000)));
    this.reading.on_screen(dates);
  }
  /** Ends when each calendar of the account was asked once, or could not answer. */
  async look_now(account_id: string, cause: LookCause): Promise<void> {
    await this.reading.look_now(account_id, cause);
  }
  /** What an agent changes at the service itself is a change of this agent, and not "in Google". */
  readonly agent_actions: AgentActionWatcher = {
    watches: (service) => calendar_services.has(service),
    around: async ({ account_id, input, agent }, act) => {
      const { principal, conversationId, for_whom = null } = agent;
      const who: By['who'] =
        principal.kind === 'owner' || principal.kind === 'unidentified'
          ? { kind: 'not_known' }
          : { kind: 'agent', agent: principal, conversation_id: conversationId };
      return await this.reading.while_agent_acts(account_id, { who, for_whom }, async () => {
        const answer = await act();
        const given = answer.state === 'done' ? [input, answer.result] : [input];
        return { answer, outside_event_ids: event_ids_in(given) };
      });
    },
  };

  private read<T>(work: (sql: ReadSql) => T): T {
    return this.runtime.database.read(work);
  }
}
/** The events that a tool names, in its input and in its answer. Each service names them in its way. */
function event_ids_in(value: unknown, depth = 0): string[] {
  if (depth > 6 || typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([name, one]) =>
    typeof one === 'string'
      ? /^(event_?)?id$/i.test(name)
        ? [one]
        : []
      : event_ids_in(one, depth + 1),
  );
}
