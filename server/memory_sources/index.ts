/**
 * What the memory learns from: which accounts, which Slack channels and which public links, and
 * when it reads them. The switch of an account is its approval in Connections, so nothing here
 * keeps a second copy of it.
 */
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { is_used_up } from '../drivers/core/question.ts';
import type { ActionAnswer, BuiltInScript } from '../connections/contracts.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import {
  MAC_SOURCE_IDS,
  MAC_SOURCES,
  type MacSource,
  type MacSourceChoices,
  type MemoryReading,
} from '../memory/contracts.ts';
import type { ConnectionAccount } from '../shared/connections.ts';
import { has_channels, MEMORY_SERVICES } from './contracts.ts';
import type {
  MemoryAccount,
  MemoryChannel,
  MemoryCalendar,
  MemoryService,
  MemorySourcesChange,
  MemorySourcesView,
} from './contracts.ts';
import * as data from './data.ts';
import { Door } from './door/index.ts';
import type { DoorAccount, DoorAnswer, DoorRequest, Login } from './door/index.ts';
import {
  account_options,
  channel_options,
  link_options,
  source_id,
} from './logic/gbrain_sources.ts';
import { kind_of, public_link } from './logic/links.ts';
import { is_due } from './logic/times.ts';
import { failed_items, read_service, ServiceRefused } from './readers/index.ts';
import type { AskService, ReadPart } from './readers/index.ts';
import { list_of, text_of } from './readers/records.ts';

/** The name that Connections approves. */
const MEMORY: BuiltInScript = { built_in: 'memory', name: 'Self-improving staff' };
/** A Mac gives two sources. Each has its own approval, and its own right in macOS. */
const MAC: Readonly<Record<MacSource, { script: BuiltInScript; right: 'disk' | 'contacts' }>> = {
  imessage: { script: MEMORY, right: 'disk' },
  contacts: { script: { ...MEMORY, built_in: 'memory_contacts' }, right: 'contacts' },
};
const is_source = (service: string): service is MemoryService =>
  (MEMORY_SERVICES as readonly string[]).includes(service);
/**
 * With a pasted key, Slack takes no direct request, and the key of an X app does not say who the
 * person is.
 */
const needs_sign_in = ({ service, auth_type }: ConnectionAccount): boolean =>
  (has_channels(service) || service === 'twitter') && auth_type !== 'oauth2';

const CHECK_SECONDS = 60;
/** How old the state of a Mac can be while no page shows it. */
const LOOK_SECONDS = 15 * 60;
/** GBrain starts one process for each reading, and a first reading can take long. */
const READINGS_AT_ONCE = 3;
/** The answers of a service that GBrain follows: the next page, and "slow down". */
const HANDED_ON = ['link', 'retry-after', 'x-ratelimit-remaining', 'x-ratelimit-reset'];

/** What a home saved when it read a Mac with GBrain Helper. */
export interface OldMacs {
  read(): MacSourceChoices;
  forget(): void;
}
/** The Mac went away or took its access back. The page says so, and the place has no fault. */
class MacCannotAnswer extends Error {}

/** Something that the memory reads on its own times. */
interface Place {
  readonly id: string;
  readonly kind: MemoryService | 'link';
  /** Null for a public link. */
  readonly account_id: string | null;
  read(reading: MemoryReading): Promise<void>;
}
export interface MemorySourcesRuntime {
  readonly database: Database;
  readonly connections: Pick<ConnectionOperations, 'run' | 'accounts' | 'permissions' | 'imessage'>;
  now(): number;
}
export class MemorySources {
  private readonly runtime: MemorySourcesRuntime;
  private readonly door = new Door((account, request) => this.pass_on(account, request));
  /** When each place was read. A new start of the home reads each one again, and finds little. */
  private readonly read_at = new Map<string, number>();
  private readonly running = new Map<string, Promise<void>>();
  /** How often each place failed since its last good reading. */
  private readonly failures = new Map<string, number>();
  private readonly calendar_failures = new Map<
    string,
    Map<string, { at: number; count: number }>
  >();
  /** What was read and not saved yet, so that a service does not get, or charge, the same again. */
  private readonly unsaved = new Map<string, ReadPart>();
  /** A service said "slow down" for this account until then. */
  private readonly quiet_until = new Map<string, number>();
  private agent_changes = 0;
  private reading: () => MemoryReading | null = () => null;
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(runtime: MemorySourcesRuntime) {
    this.runtime = runtime;
  }

  /** `reading` gives null while the memory is off. */
  start(reading: () => MemoryReading | null, old?: OldMacs): void {
    this.reading = reading;
    const adopt = old && this.adopt_macs(old);
    void adopt?.catch((error) => console.error('The Macs of the memory were not connected', error));
    this.timer = setInterval(() => {
      void this.runtime.connections.imessage.look(LOOK_SECONDS);
      this.look();
    }, CHECK_SECONDS * 1000);
    this.timer.unref();
  }
  private look(): void {
    const open = this.reading();
    if (open) this.read_what_is_due(open, () => this.reading() === null);
  }
  /** A meeting can wait because the agent that files it had no use left. */
  agents_changed(): void {
    this.agent_changes++;
    for (const id of this.failures.keys()) this.read_at.delete(id);
    this.look();
  }
  /** The memory ends its own processes, so a reading stops with it. */
  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.door.close();
    await this.settled();
  }
  async settled(): Promise<void> {
    await Promise.all(this.running.values());
  }

  look_at_macs(): void {
    void this.runtime.connections.imessage.look();
  }
  /** The same Mac becomes a connection. What learned goes on, and nothing can send. */
  async adopt_macs(old: OldMacs): Promise<void> {
    const { accounts, imessage } = this.runtime.connections;
    const choices = old.read();
    for (const source of MAC_SOURCES) {
      const choice = choices[source];
      if (!choice?.on) continue;
      const login = imessage.login_of(choice.machine_id, source === 'imessage');
      const { account_id } = await accounts.take_over('imessage', login);
      this.learn_from_mac(account_id, source, true);
    }
    old.forget();
  }

  view(): MemorySourcesView {
    const { database, connections } = this.runtime;
    const accounts = connections.accounts
      .list()
      .map((account) => ({ account, person: this.person(account.account_id) }));
    return database.read((sql) => ({
      accounts: MEMORY_SERVICES.flatMap((service) =>
        accounts
          .filter(({ account }) => account.service === service)
          .map(({ account, person }) => this.shown(sql, account, service, person)),
      ),
      links: data.list_links(sql).map((link) => ({
        ...{ ...link, kind: kind_of(link.url) },
        unreadable: this.failures.has(source_id('link', link.url)),
      })),
    }));
  }
  /** One switch can cover several GBrain sources, including calendars no longer shared. */
  async archive(key: string, action?: 'archive' | 'restore') {
    const archive = this.reading()?.archive;
    if (!archive)
      throw new PlannerError('validation', 'Turn memory on to manage archived sources.');
    const { database } = this.runtime;
    const ids = new Set<string>();
    const link = database
      .read((sql) => data.list_links(sql))
      .find((item) => 'link-' + item.link_id === key);
    const mac = MAC_SOURCES.find((source) => MAC_SOURCE_IDS[source] === key);
    const account = link || mac ? undefined : this.account(key);
    const person = account ? this.person(key) : null;
    if (link) ids.add(source_id('link', link.url));
    else if (mac) ids.add(key);
    else if (account && person && is_source(account.service)) {
      const { service } = account;
      ids.add(service === 'imessage' ? MAC_SOURCE_IDS.imessage : account_source(service, person));
      if (service === 'fireflies') ids.add(source_id(service, person));
      const saved = database.read((sql) => data.read_source(sql, key));
      if (saved.person === person && (has_channels(service) || service === 'googlecalendar')) {
        for (const channel of saved.channels) ids.add(source_id(service, person, channel));
        for (const id of list_of(saved.last_read, 'sources'))
          if (typeof id === 'string') ids.add(id);
      }
    } else throw new PlannerError('validation', 'This source is no longer connected.');
    const list = async () => (await archive.list()).filter(({ id }) => ids.has(id));
    let known = await list();
    if (action) {
      if (account && person !== this.person(key))
        throw new PlannerError('validation', 'The account changed.');
      if (account && action === 'archive' && known.length) await this.learn(account, false);
      if (mac && action === 'archive')
        for (const row of this.view().accounts)
          if (row.mac) this.learn_from_mac(row.account_id, mac, false);
      for (const source of known)
        if (source.archived !== (action === 'archive'))
          await archive.change(source.id, action === 'archive');
      known = await list();
    }
    const archived = known.filter((source) => source.archived).length;
    return { archived, active: known.length - archived };
  }
  private remember_sources(account_id: string, person: string, ids: string[]) {
    const { database } = this.runtime;
    database.write((tx) => {
      const saved = data.read_source(tx, account_id);
      if (saved.person !== person) return;
      const known = new Set(list_of(saved.last_read, 'sources'));
      const before = known.size;
      for (const id of ids) known.add(id);
      if (known.size !== before)
        data.save_source(tx, account_id, { ...saved, last_read: { sources: [...known] } });
    });
  }
  /** The channels of a Slack account that it can read, with the ones that the person chose. */
  channels(account_id: string): Promise<readonly MemoryChannel[]> {
    return this.channels_of(account_id);
  }
  private async channels_of(account_id: string, login?: Login): Promise<readonly MemoryChannel[]> {
    const { database } = this.runtime;
    const account = this.account(account_id);
    if (!has_channels(account.service))
      throw new PlannerError('validation', `${account.service_name} has no channels.`);
    const chosen = new Set(database.read((sql) => data.read_source(sql, account_id)).channels);
    const found: MemoryChannel[] = [];
    let cursor = '';
    do {
      const answer = await this.ask(account_id, login).tool('list_conversations', {
        types: ['public_channel', 'private_channel'],
        excludeArchived: true,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      });
      for (const channel of list_of(answer, 'conversations')) {
        const channel_id = text_of(channel, 'channelId');
        // Slack also lists the public channels that this account is not in.
        if (!is_record(channel) || channel.isMember !== true || !channel_id) continue;
        found.push({
          channel_id,
          name: text_of(channel, 'name') || channel_id,
          private: channel.isPrivate === true,
          chosen: chosen.has(channel_id),
        });
      }
      cursor = text_of(answer, 'nextCursor');
    } while (cursor);
    return found.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  }
  async calendars(account_id: string) {
    const { connections, database } = this.runtime;
    const login = connections.accounts.read(account_id);
    if (login.service !== 'googlecalendar')
      throw new PlannerError('validation', 'Choose a Google Calendar account.');
    const { channels } = database.read((sql) => data.read_source(sql, account_id));
    const calendars = await list_calendars(this.ask(account_id, login), channels);
    return { all: channels.length === 0, calendars };
  }
  /** The caller already refused every agent. */
  async change(change: MemorySourcesChange): Promise<void> {
    const { database, now } = this.runtime;
    if ('add_link' in change) {
      const url = public_link(change.add_link);
      return database.write((tx) => data.add_link(tx, url, now()));
    }
    if ('remove_link' in change)
      return database.write((tx) => data.remove_link(tx, change.remove_link));
    const account = this.account(change.account_id);
    if ('learns' in change || 'learns_contacts' in change) {
      const [source, learns] =
        'learns' in change
          ? (['imessage', change.learns] as const)
          : (['contacts', change.learns_contacts] as const);
      const is_mac = account.service === 'imessage';
      if (source === 'contacts' && !is_mac)
        throw new PlannerError('validation', `${account.service_name} has no Apple Contacts.`);
      const key = is_mac ? MAC_SOURCE_IDS[source] : account.account_id;
      if (learns && this.reading()?.archive && (await this.archive(key)).archived)
        throw new PlannerError('validation', 'Restore the archived source before reading it.');
      if (is_mac) return this.learn_from_mac(account.account_id, source, learns);
      return await this.learn(account, learns);
    }
    if ('calendars' in change) {
      const { account_id, calendars } = change;
      const person = this.person(account_id);
      const available = await this.calendars(account_id);
      const ids = new Set(available.calendars.map((c) => c.id));
      const picked = calendars === 'all' ? [] : calendars;
      if (this.person(account_id) !== person || picked.some((id) => !ids.has(id)))
        throw new PlannerError('validation', 'The calendar list changed. Open it again.');
      return this.choose(account_id, picked);
    }
    if (!has_channels(account.service))
      throw new PlannerError('validation', `${account.service_name} has no channels.`);
    this.choose(account.account_id, change.channels);
  }
  private read_what_is_due(reading: MemoryReading, stopped: () => boolean): void {
    const { now } = this.runtime;
    const due = this.places(reading.time_zone)
      .filter(
        ({ id, kind, account_id }) =>
          !this.running.has(id) &&
          !reading.archive?.hidden(id) &&
          (this.quiet_until.get(account_id ?? '') ?? 0) <= now() &&
          is_due(kind, this.read_at.get(id), now(), reading.time_zone, this.failures.get(id) ?? 0),
      )
      // Who waits longest comes first, so a mailbox that is always due does not hold up the others.
      .sort((a, b) => (this.read_at.get(a.id) ?? 0) - (this.read_at.get(b.id) ?? 0));
    for (const place of due.slice(0, READINGS_AT_ONCE - this.running.size)) {
      const { id } = place;
      const changes = this.agent_changes;
      const work = place
        .read(reading)
        .then(
          () => void this.failures.delete(id),
          (error: unknown) => {
            // A memory that is turned off ends its readings, and the place has no fault.
            if (stopped() || error instanceof MacCannotAnswer) return;
            // A used-up account is no fault of the place. `agents_changed` reads it again.
            this.failures.set(id, (this.failures.get(id) ?? 0) + (is_used_up(error) ? 0 : 1));
            console.warn(`The memory could not read ${id}`, String(error));
          },
        )
        .finally(() => {
          this.running.delete(id);
          if (changes === this.agent_changes || !this.failures.has(id)) this.read_at.set(id, now());
        });
      this.running.set(id, work);
    }
  }
  private places(time_zone: string): Place[] {
    const { accounts, links } = this.view();
    return [
      ...accounts
        .filter(
          ({ learns, mac, state, needs_sign_in }) =>
            (learns || mac?.learns_contacts) && state === 'active' && !needs_sign_in,
        )
        .flatMap((account) => this.places_of(account, time_zone)),
      ...links.map((link): Place => {
        const id = source_id('link', link.url);
        // GBrain refuses a public link in a process that has the door.
        const from = { options: link_options(link), environment: {} };
        return {
          ...{ id, kind: 'link', account_id: null },
          read: async (r) => {
            await r.read({ id, from });
          },
        };
      }),
    ];
  }
  /** A reading goes on only for the person who was signed in when it began. */
  private places_of(account: MemoryAccount, time_zone: string): Place[] {
    if (account.mac) return this.places_of_mac(account);
    const { account_id, service } = account;
    const { connections, database } = this.runtime;
    const login = connections.accounts.read(account_id);
    const person = connections.accounts.person(login);
    const place = (id: string, read: Place['read']): Place => ({
      ...{ id, kind: service, account_id },
      read,
    });
    const by_gbrain = (id: string, options: readonly string[]): Place =>
      place(id, async (reading) => {
        if (has_channels(service)) this.remember_sources(account_id, person, [id]);
        const environment = await this.door.settings({ login, service, person });
        if (service !== 'fireflies') {
          await reading.read({ id, from: { options, environment } });
          return;
        }
        const fallback = await reading.read({
          id,
          from: { options, environment, summary_id: source_id(service, person) },
          still_learns: () => this.still_learns(account_id, person),
        });
        database.write((tx) => {
          const saved = data.read_source(tx, account_id);
          if (
            saved.person !== person ||
            text_of(saved.last_read, 'summary_fallback') === (fallback ?? '')
          )
            return;
          data.save_source(tx, account_id, {
            ...saved,
            last_read: fallback ? { summary_fallback: fallback } : null,
          });
        });
      });
    if (has_channels(service))
      return database
        .read((sql) => data.read_source(sql, account_id))
        .channels.map((channel) =>
          by_gbrain(source_id(service, person, channel), channel_options(channel, time_zone)),
        );
    const id = account_source(service, person);
    const options = account_options(service, person);
    if (service === 'googlecalendar' && options) {
      return [
        place(id, async (reading) => {
          const { channels } = database.read((sql) => data.read_source(sql, account_id));
          const ids = channels.length
            ? channels
            : (await list_calendars(this.ask(account_id, login), channels)).map((c) => c.id);
          this.remember_sources(
            account_id,
            person,
            ids.map((calendar) =>
              calendar === 'primary' ? id : source_id(service, person, calendar),
            ),
          );
          const failures =
            this.calendar_failures.get(id) ?? new Map<string, { at: number; count: number }>();
          this.calendar_failures.set(id, failures);
          const current = new Set(ids);
          for (const previous of failures.keys())
            if (!current.has(previous)) failures.delete(previous);
          for (const calendar of ids) {
            const active = database.read((sql) => {
              const source = data.read_source(sql, account_id);
              return (
                this.learns(sql, account_id) &&
                source.person === person &&
                (!source.channels.length || source.channels.includes(calendar))
              );
            });
            if (!active || (this.quiet_until.get(account_id) ?? 0) > this.runtime.now()) break;
            const calendar_id = calendar === 'primary' ? id : source_id(service, person, calendar);
            if (reading.archive?.hidden(calendar_id)) continue;
            const last = failures.get(calendar);
            if (last && !is_due(service, last.at, this.runtime.now(), time_zone, last.count))
              continue;
            // GBrain can report a successful sync even when Google refused this calendar.
            let refused = false;
            let account_refused = false;
            const environment = await this.door.settings({
              login,
              service,
              person,
              on_answer: ({ status, body }) => {
                refused ||= status === 403 || status === 404;
                account_refused ||=
                  status === 401 ||
                  status === 429 ||
                  (status === 403 && /rateLimitExceeded|quotaExceeded/i.test(JSON.stringify(body)));
              },
            });
            try {
              await reading.read({
                id: calendar_id,
                from: {
                  environment,
                  options:
                    calendar === 'primary' ? options : [...options, '--calendar-id', calendar],
                },
              });
            } catch (error) {
              if (error instanceof ServiceRefused && (error.status === 401 || error.status === 429))
                throw error;
              refused = true;
            }
            if (account_refused || (this.quiet_until.get(account_id) ?? 0) > this.runtime.now())
              throw new Error('Google refused this account.');
            if (refused)
              failures.set(calendar, { at: this.runtime.now(), count: (last?.count ?? 0) + 1 });
            else failures.delete(calendar);
          }
        }),
      ];
    }
    return [
      options
        ? by_gbrain(id, options)
        : place(id, (reading) => this.read_ourselves(login, id, reading)),
    ];
  }
  /** GBrain reads a Mac as it reads its own helper, and the connection answers. */
  private places_of_mac({ account_id, learns, mac }: MemoryAccount): Place[] {
    const { accounts, imessage } = this.runtime.connections;
    const login = accounts.read(account_id);
    const can_answer = (source: MacSource): boolean => {
      const now = imessage.mac(login);
      return now?.is_away === false && now.access?.[MAC[source].right] === true;
    };
    return MAC_SOURCES.filter(
      (source) => (source === 'imessage' ? learns : mac!.learns_contacts) && can_answer(source),
    ).map((source) => ({
      ...{ id: MAC_SOURCE_IDS[source], kind: 'imessage', account_id },
      read: async (reading) => {
        try {
          await reading.read_mac(source, async (endpoint, query) => {
            const input = { method: 'GET', endpoint, query };
            const answer = await this.run(account_id, null, input, login, MAC[source].script);
            return result_of(answer) as { status: number; data: unknown };
          });
        } catch (error) {
          await imessage.look(0);
          throw can_answer(source) ? error : new MacCannotAnswer('The Mac cannot answer now.');
        }
      },
    }));
  }
  /** GBrain has one source for messages and one for contacts, so each comes from one Mac. */
  private learn_from_mac(account_id: string, source: MacSource, learns: boolean): void {
    const { database, connections } = this.runtime;
    const { permissions } = connections;
    const { script } = MAC[source];
    const accounts = connections.accounts.list();
    database.write((tx) => {
      if (!learns) return permissions.take_back_built_in(tx, account_id, script);
      for (const other of accounts)
        if (other.service === 'imessage' && other.account_id !== account_id)
          permissions.take_back_built_in(tx, other.account_id, script);
      if (!this.learns(tx, account_id, script))
        permissions.approve_built_in(tx, account_id, script, 'reading');
    });
    this.read_at.delete(MAC_SOURCE_IDS[source]);
  }
  private async read_ourselves(login: Login, id: string, reading: MemoryReading): Promise<void> {
    const { database, now } = this.runtime;
    const { account_id, service } = login;
    const { person } = database.read((sql) => data.read_source(sql, account_id));
    /** False when the person turned it off, or another person signed in, during a long read. */
    const save = async (part: ReadPart): Promise<boolean> => {
      const { pages, last_read } = part;
      this.unsaved.set(id, part);
      // Without a new meeting, an earlier one can still wait to be filed.
      if (pages.length || service === 'circleback') {
        const still_learns = () => this.still_learns(account_id, person);
        await reading.read({ id, from: { pages }, still_learns });
        // A long reading that is cut again and again still gets on.
        this.failures.delete(id);
      }
      this.unsaved.delete(id);
      return database.write((tx) => {
        const source = data.read_source(tx, account_id);
        if (!this.learns(tx, account_id) || source.person !== person) return false;
        data.save_source(tx, account_id, { ...source, last_read });
        return true;
      });
    };
    const unsaved = this.unsaved.get(id);
    if (unsaved && !(await save(unsaved))) return;
    const { last_read } = database.read((sql) => data.read_source(sql, account_id));
    const parts = read_service(
      service,
      this.ask(account_id, login),
      last_read,
      now(),
      reading.time_zone,
    );
    for await (const part of parts) if (!(await save(part))) return;
  }
  /** A request of GBrain. Connections decides, and this only gives the answer back. */
  private async pass_on(
    { login }: DoorAccount,
    { method, endpoint, query, body }: DoorRequest,
  ): Promise<DoorAnswer> {
    const headers = { 'content-type': 'application/json' };
    const input = { method, endpoint, query, ...(body === undefined ? {} : { body, headers }) };
    let answer: ActionAnswer;
    try {
      answer = await this.run(login.account_id, null, input, login);
    } catch (error) {
      if (!(error instanceof PlannerError)) throw error;
      return google_words(403, 'forbidden', error.message);
    }
    if (answer.state === 'done') {
      const {
        status,
        headers: all,
        data: found,
      } = answer.result as {
        status: number;
        headers?: Record<string, string>;
        data: unknown;
      };
      return { status, headers: handed_on(all ?? {}), body: found };
    }
    if (answer.state === 'waiting') throw new Error('The memory cannot wait for a card.');
    const { status, code, message } = answer;
    const answered = google_words(status ?? 502, code, message);
    return { ...answered, headers: handed_on(answer.headers) };
  }
  private async run(
    account: string,
    tool: string | null,
    input: Record<string, unknown>,
    login?: Login,
    script = MEMORY,
  ): Promise<ActionAnswer> {
    const { connections, now } = this.runtime;
    const answer = await connections.run(script, { account, tool, input }, login);
    if (answer.state === 'failed' && answer.status === 429) {
      const seconds = Number(answer.headers['retry-after']);
      if (seconds > 0) this.quiet_until.set(account, now() + seconds);
    }
    return answer;
  }
  private account(account_id: string): ConnectionAccount {
    const account = this.runtime.connections.accounts.show(account_id);
    if (!is_source(account.service))
      throw new PlannerError('validation', `The memory cannot read ${account.service_name}.`);
    return account;
  }
  private person(account_id: string): string {
    const { accounts } = this.runtime.connections;
    return accounts.person(accounts.read(account_id));
  }
  private learns(sql: ReadSql, account_id: string, script = MEMORY): boolean {
    return this.runtime.connections.permissions.built_in_is_approved(sql, account_id, script);
  }
  private still_learns(account_id: string, person: string | null): boolean {
    return this.runtime.database.read(
      (sql) => this.learns(sql, account_id) && data.read_source(sql, account_id).person === person,
    );
  }
  private shown(
    sql: ReadSql,
    account: ConnectionAccount,
    service: MemoryService,
    person: string,
  ): MemoryAccount {
    const { account_id, service_name, name, state } = account;
    const learns = this.learns(sql, account_id);
    const { channels, last_read } = data.read_source(sql, account_id);
    const fallback = text_of(last_read, 'summary_fallback');
    const mac = account.mac && {
      ...account.mac,
      learns_contacts: this.learns(sql, account_id, MAC.contacts.script),
    };
    const places = mac
      ? [
          ...(learns ? [MAC_SOURCE_IDS.imessage] : []),
          ...(mac.learns_contacts ? [MAC_SOURCE_IDS.contacts] : []),
        ]
      : has_channels(service)
        ? channels.map((channel) => source_id(service, person, channel))
        : [account_source(service, person)];
    return {
      ...{ account_id, service, service_name, name, state, learns },
      needs_sign_in: needs_sign_in(account),
      unreadable:
        (learns || mac?.learns_contacts === true) &&
        places.some((id) => this.failures.get(id) || this.calendar_failures.get(id)?.size),
      ...(learns &&
      service === 'fireflies' &&
      (fallback === 'access_denied' || fallback === 'unavailable')
        ? { summary_fallback: fallback }
        : {}),
      failed_items: learns ? failed_items(last_read) : null,
      channels: has_channels(service) ? channels.length : null,
      calendars: service === 'googlecalendar' ? channels.length || 'all' : null,
      ...(mac && { mac }),
    };
  }
  private async learn(account: ConnectionAccount, learns: boolean): Promise<void> {
    const { database, connections } = this.runtime;
    const { account_id } = account;
    if (learns && needs_sign_in(account))
      throw new PlannerError(
        'validation',
        `Sign in to ${account.service_name}. The memory cannot read with a key.`,
      );
    const login = connections.accounts.read(account_id);
    const person = connections.accounts.person(login);
    const fresh = database.write((tx) => {
      if (!learns) {
        connections.permissions.take_back_built_in(tx, account_id, MEMORY);
        return false;
      }
      if (this.learns(tx, account_id)) return false;
      const same_person = data.read_source(tx, account_id).person === person;
      if (!same_person) data.save_source(tx, account_id, { person, channels: [], last_read: null });
      connections.permissions.approve_built_in(tx, account_id, MEMORY, 'reading');
      return !same_person;
    });
    // Somebody invited the bot to each of its channels. A person is in many that they did not choose.
    if (!fresh || account.service !== 'slackbot') return;
    try {
      const found = await this.channels_of(account_id, login);
      const all = found.map(({ channel_id }) => channel_id);
      if (this.person(account_id) === person) this.choose(account_id, all);
    } catch (error) {
      // The switch is on, and its row asks for the channels.
      console.warn('the channels of the Slack bot could not be read', String(error));
    }
  }
  private choose(account_id: string, chosen: readonly string[]): void {
    const person = this.person(account_id);
    const channels = [...new Set(chosen)];
    this.runtime.database.write((tx) =>
      data.save_source(tx, account_id, { ...data.read_source(tx, account_id), person, channels }),
    );
  }
  private ask(account_id: string, login?: Login): AskService {
    const run = async (tool: string | null, input: Record<string, unknown>): Promise<unknown> =>
      result_of(await this.run(account_id, tool, input, login));
    return {
      tool: run,
      direct: async (endpoint, query) => {
        const answer = await run(null, { method: 'GET', endpoint, query });
        return is_record(answer) ? answer.data : null;
      },
    };
  }
}
// GBrain's google calendars command needs its own vault. Connections holds the login here.
async function list_calendars(
  ask: AskService,
  chosen: readonly string[],
): Promise<MemoryCalendar[]> {
  const found = new Map<string, MemoryCalendar>();
  let pageToken = '';
  do {
    const page = await ask.direct('/users/me/calendarList', {
      maxResults: '250',
      showHidden: 'true',
      minAccessRole: 'reader',
      ...(pageToken ? { pageToken } : {}),
    });
    if (!is_record(page)) throw new Error('Google did not return a calendar list.');
    for (const item of list_of(page, 'items')) {
      const address = text_of(item, 'id');
      if (!address || !is_record(item) || item.deleted || item.accessRole === 'freeBusyReader')
        continue;
      const primary = item.primary === true;
      const id = primary ? 'primary' : address;
      found.set(id, {
        id,
        primary,
        name: text_of(item, 'summaryOverride') || text_of(item, 'summary') || address,
        chosen: !chosen.length || chosen.includes(id),
      });
    }
    pageToken = text_of(page, 'nextPageToken');
  } while (pageToken);
  return [...found.values()];
}
function result_of(answer: ActionAnswer): unknown {
  if (answer.state === 'done') return answer.result;
  // A script of Regular Staff never waits for a card.
  if (answer.state === 'waiting') throw new Error('The memory cannot wait for a card.');
  throw new ServiceRefused(answer.message, answer.status);
}
const handed_on = (headers: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => HANDED_ON.includes(name)));
/** GBrain reads the reason of a refusal in the body, in the words of the service or of Google. */
function google_words(status: number, reason: string, message: string): DoorAnswer {
  let body: unknown = { error: { code: status, message, errors: [{ reason, message }] } };
  try {
    body = JSON.parse(message);
  } catch {
    // Not the body of the service, but a sentence.
  }
  return { status, headers: {}, body };
}

// Transcript mode belongs to the GBrain registration. Keep the old summary source intact.
function account_source(service: MemoryService, person: string) {
  return service === 'fireflies' ? source_id(service, person, 'full') : source_id(service, person);
}
