/** The accounts of connected services: connect, sign in, renew, check and disconnect. */
import { PEOPLE, PeopleAccounts } from '../../people/accounts/index.ts';
import { people_can_read } from '../permissions/logic/built_in_scripts.ts';
import type { AppScheme } from '../../shared/appAddress.ts';
import { message_service } from '../../shared/message_replies.ts';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { EventMutation } from '../../conversation/record/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { RequestContext } from '../../core/contracts.ts';
import { NotTaken } from '../../core/http/not_taken.ts';
import type { Database, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { chat_of_cards, origin_conversation } from '../../request_cards/origin.ts';
import type {
  CloudAccount,
  ConnectAttempt,
  ConnectionAccount,
  ConnectStarted,
} from '../../shared/connections.ts';
import type { ConnectionCard } from '../../shared/conversationView.ts';
import type { PendingSignIn } from '../cards/data.ts';
import type { ConnectionCards } from '../cards/index.ts';
import { CHECK_INTERVAL_SECONDS, CONNECT_ATTEMPT_SECONDS } from '../configuration.ts';
import type { ConnectorAuth, ConnectorClient, ConnectorLogin } from '../connector/client.ts';
import type { ForTheHomeOnly, ServiceProgram, SignInAsked } from '../contracts.ts';
import type { Permissions } from '../permissions/index.ts';
import * as data from './data.ts';
import type { AccountRow } from './data.ts';
import type { Logins } from './logins.ts';
import {
  copied_marks,
  copied_person,
  is_copied,
  own_account_id,
} from './logic/account_identity.ts';
import { has_string } from './logic/has_string.ts';
import { is_same_login, signed_in_again } from './logic/made_for.ts';
import type {
  FieldsEntered,
  NewLogin,
  SignInState,
  StartedSignIn,
  WaysToSignIn,
} from './ways/contracts.ts';

interface Attempt {
  readonly sign_in: StartedSignIn;
  readonly service: string;
  /** The iPhone app opened the sign-in, so the last page sends the person back to this scheme. */
  readonly iphone_scheme: AppScheme | null;
  readonly target: string | null;
  /** The rows of a computer that this sign-in is for. */
  readonly found_marks: readonly string[];
  readonly order: number;
  result: ConnectAttempt | null;
  finishing: Promise<void> | null;
}
/** What the User did last for one account: a sign-in or key that was saved, or a Disconnect. */
interface NewestChange {
  readonly service: string;
  readonly person: string | null;
  readonly order: number;
  readonly disconnected: boolean;
}
/** The person reads why their sign-in or key was not saved. */
class NotCounted extends PlannerError {
  constructor(disconnected: boolean) {
    super(
      'validation',
      disconnected
        ? 'You disconnected this account in the meantime, so it stays disconnected.'
        : 'This account got a newer login in the meantime, so this one does not count.',
    );
  }
}
const FOLLOW_MILLISECONDS = 2000;
const invalid = (message: string): PlannerError => new PlannerError('validation', message);

export interface AccountsRuntime {
  readonly database: Database;
  readonly client: ConnectorClient;
  readonly cards: ConnectionCards;
  readonly permissions: Permissions;
  readonly logins: Logins;
  readonly programs: Readonly<Record<string, ServiceProgram>>;
  ways(service: string): WaysToSignIn;
  now(): number;
  /** What a service is called, and its MCP address when it signs in through one. */
  service(service: string): { name: string; mcp_address: string | null; google: boolean };
  home_only(service: string): ForTheHomeOnly | undefined;
  /** By its ID in the connector. */
  renewable_logins(): ReadonlyMap<string, { ends_at: number; lifetime: number }>;
  seal(text: string): string;
  unseal(sealed: string): string | null;
}

export class Accounts {
  readonly people = new PeopleAccounts();

  private stop_people(tx: TransactionSql, account_id: string): void {
    this.runtime.permissions.take_back_built_in(tx, account_id, PEOPLE);
    this.people.account_gone(tx, account_id);
  }

  async let_people_read(account_id: string, on: boolean): Promise<ConnectionAccount> {
    const { database, permissions, cards } = this.runtime;
    await cards.shield_operation(async () =>
      database.write((tx) => {
        const row = data.read_account(tx, account_id);
        if (!people_can_read(row.service)) throw invalid('People cannot read this account.');
        if (on) permissions.approve_built_in(tx, account_id, PEOPLE, 'reading');
        else this.stop_people(tx, account_id);
      }),
    );
    return this.show(account_id);
  }

  private readonly runtime: AccountsRuntime;
  /** A sign-in lasts ten minutes. If the home restarts, the person starts it again. */
  private readonly attempts = new Map<string, Attempt>();
  /** New logins that no account names yet. */
  private connecting = 0;
  private readonly starting = new Map<number, string>();
  private readonly revoking = new Map<Promise<void>, string>();
  /** Each sign-in and key gets its number when the User starts it, and not when it finishes. */
  private last_order = 0;
  /** By account, also after its end. A restart ends each open sign-in, so this can end with it. */
  private readonly newest = new Map<string, NewestChange>();
  /** Logins that no account must get again, also if the connector did not remove them. */
  private readonly dropped = new Set<string>();
  constructor(runtime: AccountsRuntime) {
    this.runtime = runtime;
  }

  private describe(sql: ReadSql, row: AccountRow) {
    const { permissions, ways } = this.runtime;
    const account = data.public_account(
      row,
      permissions.permission(sql, row.account_id),
      permissions.scripts(sql, row.account_id),
    );
    if (people_can_read(row.service))
      account.people_reads = permissions.built_in_is_approved(sql, row.account_id, PEOPLE);
    if (row.state === 'active' && ways(row.service).unavailable?.(row.account_id))
      account.unavailable = true;
    return account;
  }
  /** The state of a Mac reads the database itself, so it comes after the read of the accounts. */
  private with_mac(row: AccountRow, account: ConnectionAccount): ConnectionAccount {
    const mac = this.runtime.ways(row.service).mac?.(row);
    return mac ? { ...account, mac } : account;
  }
  async retry_google_api(account_id: string): Promise<{ checked: boolean }> {
    const row = this.read(account_id);
    if (!this.runtime.logins.google_api(row))
      throw invalid('Refresh Connections and check this account again.');
    const checked = await this.runtime.ways(row.service).works(row);
    if (checked === false) await this.runtime.logins.stop(row);
    return { checked: checked !== null };
  }
  list(): ConnectionAccount[] {
    const { database } = this.runtime;
    const listed = database.read((sql) =>
      data
        .list_accounts(sql)
        .filter((row) => !this.runtime.home_only(row.service))
        .map((row) => ({
          row,
          account: {
            google_api: this.runtime.logins.google_api(row),
            ...this.describe(sql, row),
          },
        })),
    );
    return listed.map(({ row, account }) => this.with_mac(row, account));
  }
  /**
   * The ID that the service gives this person, for Google the address. It outlives the account. If
   * the service gives none, each sign-in is somebody new. A renewal of the login is no sign-in.
   */
  person(row: AccountRow): string {
    return row.provider_account_id ?? row.connector_id ?? row.account_id;
  }
  /** The accounts that only the home uses. No agent sees them. */
  cloud(): CloudAccount[] {
    return this.runtime.database.read((sql) =>
      data.list_accounts(sql).flatMap((row) => {
        const own = this.runtime.home_only(row.service);
        if (!own) return [];
        const { account_id, service, service_name, name, state } = row;
        return {
          ...{ account_id, service, service_name, name, state },
          task_count: own.task_count(sql, account_id),
          billing_address: own.billing_address,
        };
      }),
    );
  }
  show(account_id: string): ConnectionAccount {
    const { row, account } = this.runtime.database.read((sql) => {
      const found = data.read_account(sql, account_id);
      return { row: found, account: this.describe(sql, found) };
    });
    return this.with_mac(row, account);
  }
  /** An agent names an account by its ID, its address or its service. */
  find(named: string): AccountRow {
    const rows = this.runtime.database.read(data.list_accounts);
    return data.named_account(
      rows.filter((row) => !this.runtime.home_only(row.service)),
      named,
    );
  }
  /** The accounts that a program names in its text, with a name that `find` takes. */
  named_in(text: string): AccountRow[] {
    const rows = this.runtime.database.read(data.list_accounts);
    return rows.filter((row) =>
      [row.account_id, ...data.names_of(row)].some((name) => {
        if (!has_string(text.toLowerCase(), name.toLowerCase())) return false;
        try {
          return this.find(name).account_id === row.account_id;
        } catch {
          return false;
        }
      }),
    );
  }
  /** For the home itself, which already has the ID. */
  read(account_id: string): AccountRow {
    return this.runtime.database.read((sql) => data.read_account(sql, account_id));
  }
  /**
   * Renews each of these accounts when less than half of its time is left, so that a copy of its
   * login on another machine works for long after the home goes away.
   */
  async renew_early(account_ids: ReadonlySet<string>): Promise<void> {
    const { database, client, cards } = this.runtime;
    const logins = this.runtime.renewable_logins();
    for (const row of database.read(data.list_accounts)) {
      const login = row.state === 'active' && logins.get(row.connector_id!);
      if (!login || !account_ids.has(row.account_id)) continue;
      if (login.ends_at - this.runtime.now() * 1000 >= login.lifetime / 2) continue;
      try {
        // Each on its own, so that a pause of the home waits for one login and not for all.
        await cards.shield_operation(async () =>
          this.runtime.logins.heard(
            row,
            await client.renew(row.connector_service, row.connector_id!, login.ends_at),
          ),
        );
      } catch (error) {
        // The copy of a move already has this login, and a renewal here can end it there.
        if (error instanceof NotTaken) return;
        console.warn('one login was not renewed early', row.service, String(error));
      }
    }
  }

  // Requests of agents

  /** With an account ID it asks for that account, also when another account of the service works. */
  async request_sign_in(
    ctx: RequestContext,
    service: string,
    reason: string,
    account_id: string | null = null,
  ): Promise<SignInAsked> {
    const { cards } = this.runtime;
    const origin = ctx.conversationId;
    if (origin === null) throw invalid('Only an agent in its conversation can ask for a sign-in.');
    const known = this.runtime.service(service);
    const chat = this.runtime.database.read((sql) => chat_of_cards(sql, origin));
    return await cards.record(chat, (tx): EventMutation<SignInAsked> => {
      const conversation = chat_of_cards(tx, origin_conversation(tx, ctx));
      const accounts = data
        .list_accounts(tx)
        .filter(
          (row) =>
            row.service === service && (account_id === null || row.account_id === account_id),
        );
      const active = accounts.find((row) => row.state === 'active');
      if (active)
        return { value: { state: 'connected', account_id: active.account_id }, payloads: [] };
      const stopped = accounts[0];
      const card: ConnectionCard = {
        type: 'sign_in',
        service,
        service_name: stopped?.service_name ?? known.name,
        account_id: stopped?.account_id ?? null,
        account_name: stopped?.name ?? null,
        reason,
      };
      const made = cards.create_once(
        tx,
        { ctx, conversation, account_id: card.account_id, card },
        (other) =>
          other.type === 'sign_in' &&
          other.service === service &&
          (account_id === null || other.account_id === account_id),
      );
      return { value: { state: 'waiting', card_id: made.value }, payloads: made.payloads };
    });
  }

  // Connect

  /** The ways to connect that a service takes, with the fields of each. */
  async ways(service: string): Promise<ConnectorAuth[]> {
    if (message_service(service)) return [];
    return this.runtime.ways(service).offered(await this.runtime.client.setup(service));
  }
  // One Google grant can cover several services.
  private provider(service: string): string {
    return this.runtime.service(service).google ? 'google' : service;
  }
  async start_sign_in(
    request: {
      service: string;
      account_id: string | null;
      mcp_address: string | null;
      client: Record<string, string> | null;
      /** Uses the setup of this account again. */
      setup_of: string | null;
      iphone_scheme: AppScheme | null;
      found_marks?: readonly string[];
    },
    public_origin: string,
  ): Promise<ConnectStarted> {
    const order = ++this.last_order;
    const now = this.runtime.now();
    for (const [id, { sign_in }] of this.attempts)
      if (sign_in.started.expires_at + CONNECT_ATTEMPT_SECONDS < now) this.attempts.delete(id);
    const { service, account_id, iphone_scheme } = request;
    const known = this.runtime.service(service);
    const setup =
      request.client ??
      this.saved_setup(
        request.setup_of ??
          account_id ??
          (known.google ? undefined : this.saved_setups(service)[0]?.account_id),
      );
    const mcp_address = setup
      ? null
      : (request.mcp_address ?? this.saved_address(account_id) ?? known.mcp_address);
    const provider = this.provider(service);
    for (const [done, other] of this.revoking) if (other === provider) await done;
    this.starting.set(order, provider);
    let sign_in: StartedSignIn;
    try {
      sign_in = await this.runtime
        .ways(service)
        .start({ service, mcp_address, setup }, public_origin);
    } finally {
      this.starting.delete(order);
    }
    const { started } = sign_in;
    this.attempts.set(started.attempt_id, {
      ...{ sign_in, service, iphone_scheme, order },
      target: account_id,
      found_marks: request.found_marks ?? [],
      result: null,
      finishing: null,
    });
    if (sign_in.home_follows) void this.follow(started.attempt_id);
    return started;
  }
  /** The person can close the app before they type the code, and the sign-in must still count. */
  private async follow(attempt_id: string): Promise<void> {
    const { expires_at } = this.attempts.get(attempt_id)!.sign_in.started;
    let last_fault = '';
    for (;;) {
      await delay(FOLLOW_MILLISECONDS, undefined, { ref: false });
      try {
        if ((await this.attempt(attempt_id)).state !== 'waiting') return;
      } catch (error) {
        if (expires_at <= this.runtime.now()) return;
        // The next look can work. The same fault is told once.
        const fault = error instanceof Error ? error.name : '';
        if (fault !== last_fault) console.warn('a look at a sign-in failed', fault);
        last_fault = fault;
      }
    }
  }
  /**
   * Connects a server that a computer has. The same key stays one account, also from another
   * program or computer. `found_marks` names the rows that this key was copied from.
   */
  async connect_copied(
    request: FieldsEntered & {
      service: string;
      account_id: null;
      service_name?: string;
      key_mark: string;
      found_marks: readonly string[];
    },
  ): Promise<ConnectionAccount> {
    const { key_mark, found_marks, ...entered } = request;
    const same = this.runtime.database.write((tx) => {
      const rows = data.list_accounts(tx);
      const has = (item: AccountRow, mark: string) =>
        copied_marks(item.provider_account_id).includes(mark);
      const same_key = rows.find((item) => has(item, key_mark));
      // A new key for a row whose old key stopped goes to the account of that row.
      const row =
        same_key ??
        rows.find((item) => item.state !== 'active' && found_marks.some((mark) => has(item, mark)));
      if (!row) return null;
      const known = same_key ? copied_marks(same_key.provider_account_id) : [key_mark];
      const person = copied_person([...known, ...found_marks]);
      data.keep_copied_from(tx, row.account_id, person, this.runtime.now());
      return { ...row, provider_account_id: person };
    });
    if (same?.state === 'active') return this.show(same.account_id);
    return await this.connect_with_fields({
      ...entered,
      person: same?.provider_account_id ?? copied_person([key_mark, ...found_marks]),
    });
  }
  async connect_with_fields(request: {
    service: string;
    account_id: string | null;
    mcp_address: string | null;
    auth_type: 'api_key' | 'custom_credential';
    fields: Record<string, string>;
    mcp_headers?: readonly { readonly name: string; readonly prefix: string }[];
    mcp_sealed_endpoint?: string;
    person?: string;
    service_name?: string;
    found_marks?: readonly string[];
  }): Promise<ConnectionAccount> {
    const order = ++this.last_order;
    this.connecting += 1;
    const connected = this.runtime.cards.shield_operation(async () => {
      const { service, account_id } = request;
      const mcp_address = request.mcp_address ?? this.saved_address(account_id);
      const login = await this.runtime.ways(service).connect({ ...request, mcp_address });
      return await this.adopt(service, account_id, order, login, request);
    });
    return await connected.finally(() => (this.connecting -= 1));
  }
  /** For a login that the home has already, so nothing asks the service. */
  async take_over(service: string, login: NewLogin): Promise<ConnectionAccount> {
    return await this.runtime.cards.shield_operation(() =>
      this.adopt(service, null, ++this.last_order, login, {}),
    );
  }
  private saved_address(account_id: string | null): string | null {
    if (account_id === null) return null;
    const row = this.runtime.database.read((sql) => data.read_account(sql, account_id));
    return row.service.startsWith('mcp:') ? row.mcp_address : null;
  }
  private saved_setup(account_id: string | undefined): Record<string, string> | null {
    if (account_id === undefined) return null;
    const { sealed_setup } = this.runtime.database.read((sql) =>
      data.read_account(sql, account_id),
    );
    const text = sealed_setup && this.runtime.unseal(sealed_setup);
    return text ? (JSON.parse(text) as Record<string, string>) : null;
  }
  /**
   * The accounts whose setup a new account of this service can use. A Google setup works for one
   * Google account, and for each of its services.
   */
  saved_setups(
    service: string,
    fits: (setup: Record<string, string>) => boolean = () => true,
  ): Array<{ account_id: string; name: string | null }> {
    const { database } = this.runtime;
    const { google } = this.runtime.service(service);
    const rows = database.read((sql) => data.list_accounts(sql));
    const taken = new Set(
      google ? rows.filter((row) => row.service === service).map(({ name }) => name) : [],
    );
    const found: Array<{ account_id: string; name: string | null }> = [];
    for (const row of rows) {
      if (row.sealed_setup === null || taken.has(row.name)) continue;
      if (google ? !this.runtime.service(row.service).google : row.service !== service) continue;
      const setup = this.saved_setup(row.account_id);
      if (!setup || !fits(setup)) continue;
      taken.add(row.name);
      found.push({ account_id: row.account_id, name: row.name });
    }
    return google ? found : found.slice(0, 1);
  }
  async attempt(attempt_id: string): Promise<ConnectAttempt> {
    const attempt = this.attempts.get(attempt_id);
    if (!attempt) return { attempt_id, state: 'timed_out', account_id: null };
    if (attempt.result) return attempt.result;
    if (attempt.finishing) await attempt.finishing;
    else {
      attempt.finishing = this.runtime.cards
        .shield_operation(() => this.finish_attempt(attempt))
        .finally(() => (attempt.finishing = null));
      await attempt.finishing;
    }
    return attempt.result ?? { attempt_id, state: 'waiting', account_id: null };
  }
  private async finish_attempt(attempt: Attempt): Promise<void> {
    const { sign_in, service, target, order, found_marks } = attempt;
    const { attempt_id } = sign_in.started;
    const answer = await sign_in.poll().catch((error: unknown): SignInState => {
      if (sign_in.started.expires_at > this.runtime.now()) throw error;
      return { state: 'timed_out' };
    });
    if (answer.state === 'waiting') return;
    if (answer.state !== 'approved') {
      attempt.result = { attempt_id, account_id: null, ...answer };
      return;
    }
    try {
      const { account_id } = await this.adopt(service, target, order, answer.login, {
        found_marks,
      });
      attempt.result = { attempt_id, state: 'connected', account_id };
    } catch (error) {
      // The service gives its approval only one time, so another look brings nothing.
      console.warn('an approved sign-in was not saved', error instanceof Error ? error.name : '');
      const why = error instanceof NotCounted ? { message: error.message } : {};
      attempt.result = { attempt_id, state: 'failed', account_id: null, ...why };
    }
  }
  /** The browser comes back from the service. */
  async finish_sign_in(
    query: string,
    public_origin: string,
  ): Promise<{ connected: boolean; iphone_scheme: AppScheme | null }> {
    const state = new URLSearchParams(query).get('state');
    const [attempt_id, attempt] =
      [...this.attempts].find(
        ([, { sign_in }]) => state !== null && sign_in.oauth_state === state,
      ) ?? [];
    const iphone_scheme = attempt?.iphone_scheme ?? null;
    try {
      // A move copies the logins during a pause, so a login that is saved then is lost.
      return await this.runtime.cards.shield_operation(async () => {
        await this.runtime.client.finish_sign_in(query, public_origin);
        const result = attempt_id ? await this.attempt(attempt_id) : null;
        return { connected: result?.state === 'connected', iphone_scheme };
      });
    } catch (error) {
      if (error instanceof NotTaken) throw error;
      console.warn('a sign-in did not finish', error instanceof Error ? error.name : '');
      return { connected: false, iphone_scheme };
    }
  }
  /**
   * What the User did for the same account after this order. Two names say if it is the same
   * account. If the service gave no name for one of them, only the account that was signed in does.
   */
  private later_change(
    order: number,
    account: { service: string; account_id: string | null; person: string | null },
  ): NewestChange | undefined {
    return [...this.newest]
      .filter(
        ([account_id, { service, person, order: other }]) =>
          other > order &&
          service === account.service &&
          (person !== null && account.person !== null
            ? person === account.person
            : account_id === account.account_id),
      )
      .map(([, change]) => change)
      .sort((one, other) => other.order - one.order)[0];
  }
  /**
   * Gives a new login to the account that it belongs to, or makes a new account. If the User did
   * something later for this account, the login is dropped.
   */
  private async adopt(
    service: string,
    target: string | null,
    order: number,
    {
      connector_service,
      mcp_address,
      setup,
      login_id,
      person,
      auth_type,
      own_login,
      account_id,
    }: NewLogin,
    { service_name, found_marks = [] }: { service_name?: string; found_marks?: readonly string[] },
  ): Promise<ConnectionAccount> {
    const { client, database, cards, permissions, now } = this.runtime;
    const known = this.runtime.service(service);
    const login = login_id === null ? null : await client.login(login_id);
    if (login && mcp_address) await client.read_mcp_tools(connector_service, login.id);
    // An MCP server names no person, so its account has room for the marks.
    const provider_account_id =
      person ??
      (login && own_account_id(login)) ??
      (found_marks.length ? copied_person(found_marks) : null);
    const next = {
      connector_service,
      mcp_address,
      connector_id: login_id,
      provider_account_id,
      // People and agents choose between accounts of a program by the name that the service knows.
      name:
        provider_account_id && !is_copied(provider_account_id)
          ? login && own_login === null
            ? login.displayName
            : provider_account_id
          : null,
      auth_type: auth_type ?? login!.authType,
      sealed_setup: setup && this.runtime.seal(JSON.stringify(setup)),
      sealed_login: own_login && this.runtime.seal(own_login),
    };
    const account_of = (rows: AccountRow[]) => {
      const same = account_id
        ? rows.find((row) => row.account_id === account_id)
        : provider_account_id === null
          ? undefined
          : rows.find((row) => row.provider_account_id === provider_account_id);
      const asked = rows.find((row) => row.account_id === target);
      const unverified =
        asked && (provider_account_id === null || asked.provider_account_id === null);
      // An update leaves this one, so that the person sees that the service needs a sign-in.
      const never_used = rows.find(
        (row) =>
          row.connector_id === null && row.provider_account_id === null && row.checked_at === null,
      );
      const known = same ?? (unverified ? asked : undefined);
      return {
        known,
        current: known ?? never_used,
        is_same: same !== undefined,
        later: this.later_change(order, {
          service,
          account_id: same?.account_id ?? target,
          person: provider_account_id,
        }),
      };
    };
    const of_service = (sql: ReadSql) =>
      data.list_accounts(sql).filter((row) => row.service === service);
    // This can be another person's account. The account stops first, so no old answer reaches it.
    const stopped = database.write((tx) => {
      const { current, is_same, later } = account_of(of_service(tx));
      if (!current || is_same || later) return null;
      data.stop_account(tx, current.account_id, now());
      return current.account_id;
    });
    if (stopped) await cards.close_for_account(stopped, signed_in_again(known.name));
    const script = this.runtime.home_only(service)?.script;
    const saved = database.write((tx) => {
      const { current, is_same, later } = account_of(of_service(tx));
      if (later) return null;
      if (current) {
        // Here, because the User can still answer a card until the last one is closed.
        if (!is_same) {
          this.stop_people(tx, current.account_id);
          permissions.end_trust(tx, current.account_id);
        }
        const marked = current.provider_account_id;
        data.use_login(
          tx,
          current.account_id,
          // Only the marks of its rows on computers. The name of a person must not stay.
          marked && next.provider_account_id === null && is_copied(marked)
            ? { ...next, provider_account_id: marked }
            : next,
          now(),
        );
        if (script) permissions.approve_built_in(tx, current.account_id, script, 'everything');
        const row = data.read_account(tx, current.account_id);
        return { row, replaced: is_same_login(current, row) ? null : current };
      }
      const created = {
        account_id: randomUUID(),
        service,
        service_name: service_name || known.name,
        ...next,
        ...permissions.starting(service),
        state: 'active' as const,
        stopped_at: null,
        checked_at: now(),
        created_at: now(),
        updated_at: now(),
      };
      data.insert_account(tx, created);
      if (script) permissions.approve_built_in(tx, created.account_id, script, 'everything');
      return { row: created, replaced: null };
    });
    if (saved === null) {
      if (login_id) await this.forget_login(login_id);
      await this.runtime.ways(service).end_replaced(next);
      const { known, later } = account_of(database.read(of_service));
      if (known?.state === 'active') return this.show(known.account_id);
      throw new NotCounted(later?.disconnected === true);
    }
    const { row, replaced } = saved;
    this.newest.set(row.account_id, {
      ...{ service, person: provider_account_id, order, disconnected: false },
    });
    this.runtime.ways(service).connected?.(row);
    if (replaced) {
      if (replaced.connector_id) await this.forget_login(replaced.connector_id);
      if (this.runtime.logins.own_login(replaced) !== own_login)
        await this.runtime.ways(service).end_replaced(replaced);
    }
    await this.end_sign_ins(row, () => true);
    return this.show(row.account_id);
  }
  private async end_sign_ins(
    { account_id, service, service_name }: AccountRow,
    is_for_new_account: (card: PendingSignIn) => boolean,
  ): Promise<void> {
    await this.runtime.cards.end_sign_ins(
      (card) =>
        card.service === service &&
        (card.known_account_id === null
          ? is_for_new_account(card)
          : card.known_account_id === account_id),
      `${service_name} is connected. Continue the work.`,
      (body) => {
        body.state = 'connected';
        if (body.card.type === 'sign_in') body.card.account_id = account_id;
      },
    );
  }
  /** The server can stop after a sign-in and before it ended the card of each chat. */
  async end_finished_sign_ins(): Promise<void> {
    for (const row of this.runtime.database.read(data.list_accounts))
      if (row.state === 'active')
        // An older account did not answer a card for an account that is gone.
        await this.end_sign_ins(row, (card) => card.created_at <= row.created_at);
  }
  /** The account no longer uses this login, so a failure here changes nothing for the person. */
  private async forget_login(connector_id: string): Promise<void> {
    this.dropped.add(connector_id);
    try {
      const login = (await this.runtime.client.logins()).find(({ id }) => id === connector_id);
      if (login) await this.runtime.client.disconnect(login, false);
    } catch (error) {
      console.warn('an old connection login could not be removed', String(error));
    }
  }
  /** An outstanding code can become a login before the service answers a revocation. */
  private async with_revocation<T>(
    service: string,
    run: (safe: boolean) => Promise<T>,
  ): Promise<T> {
    const provider = this.provider(service);
    const pending = [...this.attempts.values()].some(
      ({ service, result, finishing, sign_in }) =>
        (finishing !== null ||
          (result === null && sign_in.started.expires_at > this.runtime.now())) &&
        this.provider(service) === provider,
    );
    if (pending || [...this.starting.values()].includes(provider)) return await run(false);
    const { promise, resolve } = Promise.withResolvers<void>();
    this.revoking.set(promise, provider);
    try {
      return await run(true);
    } finally {
      this.revoking.delete(promise);
      resolve();
    }
  }
  /** `ended` is false when the service did not confirm that the login ended there too. */
  async disconnect(account_id: string): Promise<{ ended: boolean | null }> {
    return await this.runtime.cards.shield_operation(async () => {
      const row = this.runtime.database.read((sql) => data.read_account(sql, account_id));
      // Nothing can use it from now on, also if the connector does not answer.
      this.runtime.database.write((tx) => {
        const task_count = this.runtime.home_only(row.service)?.task_count(tx, account_id) ?? 0;
        // A person who can never sign in again must still get rid of the account.
        if (task_count > 0 && data.read_account(tx, account_id).state === 'active')
          throw new PlannerError(
            'validation',
            `${task_count} ${task_count === 1 ? 'Ticket still uses' : 'Tickets still use'} this account. You can disconnect it after their cloud computers are deleted.`,
            { task_count },
          );
        this.stop_people(tx, account_id);
        data.stop_account(tx, account_id, this.runtime.now());
      });
      const { service, provider_account_id: person } = row;
      const order = ++this.last_order;
      this.newest.set(account_id, { service, person, order, disconnected: true });
      /** The User can sign in again while the connector or the service answers. */
      const is_back = (): boolean =>
        this.later_change(order, { service, account_id, person })?.disconnected === false;
      const { client, database, programs } = this.runtime;
      const ways = this.runtime.ways(service);
      const conflict = () =>
        new PlannerError(
          'revision_conflict',
          'A new sign-in took over this account. Disconnect did not remove it. The service did not confirm that the old login ended.',
        );
      const still_stopped = (sql: ReadSql) => {
        const current = data.read_account(sql, account_id);
        if (current.state !== 'signed_out' || !is_same_login(current, row) || is_back())
          throw conflict();
      };
      if (row.connector_id) {
        const failed = (error: unknown): never => {
          database.read(still_stopped);
          throw error;
        };
        const logins = await client.logins().catch(failed);
        database.read(still_stopped);
        const login = logins.find(({ id }) => id === row.connector_id);
        const person = login && own_account_id(login);
        const shared = logins.some(
          (other) => other !== login && person !== null && own_account_id(other) === person,
        );
        if (login) {
          const remove = (revoke: boolean) => client.disconnect(login, revoke);
          const others = database
            .read(data.list_accounts)
            .filter((other) => other.account_id !== account_id);
          if (!shared && row.auth_type === 'oauth2' && ways.can_end(row, others))
            await this.with_revocation(service, remove).catch(failed);
          else await remove(false).catch(failed);
        }
      }
      database.write((tx) => {
        still_stopped(tx);
        data.delete_account(tx, account_id);
      });
      this.runtime.logins.forget_google_api(account_id);
      await this.runtime.cards.close_for_account(
        account_id,
        `The User disconnected ${row.service_name}, so this did not happen.`,
      );
      // A sign-in after removal created a separate row and did not clean up this login.
      if (is_back()) {
        await ways.end_replaced(row);
        throw conflict();
      }
      const ended =
        programs[service]?.sign_in.end_can_end_others && ways.can_end(row, [])
          ? await this.with_revocation(service, async (safe) => safe && (await ways.end(row)))
          : await ways.end(row);
      return { ended };
    });
  }

  /** The accounts whose login goes on at the service after `disconnect`. */
  that_disconnect_cannot_end(): ReadonlySet<string> {
    const rows = this.runtime.database.read(data.list_accounts);
    return new Set(
      rows
        .filter(
          (row) =>
            !this.runtime.ways(row.service).can_end(
              row,
              rows.filter((other) => other !== row),
            ),
        )
        .map(({ account_id }) => account_id),
    );
  }

  // Checks

  /** The logins can be older or newer than the restored accounts, so an earlier check says nothing. */
  after_restore(restored_at: number): void {
    this.runtime.database.write((tx) => data.forget_checks(tx, restored_at));
  }
  /** A home without accounts does not start the connector, except after a restore. */
  async check(restored = false): Promise<void> {
    const { database, client, now } = this.runtime;
    const [own, others] = [[] as AccountRow[], [] as AccountRow[]];
    for (const row of database.read(data.list_accounts)) {
      if (message_service(row.service)) {
        if (row.state === 'active') await this.runtime.logins.check(row);
      } else (this.runtime.home_only(row.service) ? own : others).push(row);
    }
    await Promise.all(own.map((row) => this.check_own(row)));
    if (!restored && others.length === 0) return;
    const named = new Set(database.read(data.list_accounts).map((row) => row.connector_id));
    const saved = await client.logins();
    await this.settle_unnamed_logins(saved);
    const logins = new Map(saved.map((login) => [login.id, login]));
    const rows = database.read((sql) =>
      data
        .list_accounts(sql)
        .filter(
          (row) =>
            row.state === 'active' &&
            !message_service(row.service) &&
            !this.runtime.home_only(row.service),
        ),
    );
    for (const row of rows) {
      const login = row.connector_id ? logins.get(row.connector_id) : undefined;
      // The User signed in after the list was made, so the list says nothing about this login.
      if (!login && !named.has(row.connector_id)) continue;
      if (!login || login.status !== 'active') {
        await this.runtime.logins.stop(row);
        continue;
      }
      if (row.checked_at !== null && row.checked_at > now() - CHECK_INTERVAL_SECONDS) continue;
      await this.check_account(row, login).catch((error: unknown) =>
        console.warn('one connection check did not finish', row.service, String(error)),
      );
    }
  }
  /** The connector does not renew this login. Without an answer, the next hour tries again. */
  private async check_own(row: AccountRow): Promise<void> {
    const { renew_after_seconds } = this.runtime.home_only(row.service)!;
    const { logins, now } = this.runtime;
    if (row.state !== 'active') return;
    if (row.checked_at !== null && row.checked_at > now() - renew_after_seconds) return;
    try {
      const next = await logins.next(row);
      if (next) await logins.check(next.row);
    } catch (error) {
      console.warn('one connection check did not finish', row.service, String(error));
    }
  }
  /**
   * After a restore or a stop in the middle of a sign-in, no account names a login. It goes to the
   * signed-out account of the same person. Without one it is removed.
   */
  private async settle_unnamed_logins(logins: ConnectorLogin[]): Promise<void> {
    const { database, client, now } = this.runtime;
    const signing_in = [...this.attempts.values()].some(
      ({ result, finishing, sign_in }) =>
        finishing !== null || (result === null && sign_in.started.expires_at > now()),
    );
    if (signing_in || this.connecting > 0) return;
    const works = new Set(
      logins
        .filter(({ id, status }) => status === 'active' && !this.dropped.has(id))
        .map(({ id }) => id),
    );
    const unnamed = database.write((tx) => {
      const rows = data.list_accounts(tx);
      const named = new Set(rows.map((row) => row.connector_id));
      return logins.filter((login) => {
        if (named.has(login.id)) return false;
        const person = own_account_id(login);
        const index = rows.findIndex(
          (row) =>
            person !== null &&
            works.has(login.id) &&
            // Its program needs the login too, and the connector does not give one out.
            row.sealed_login === null &&
            row.connector_service === login.service &&
            row.provider_account_id === person &&
            !(row.state === 'active' && works.has(row.connector_id ?? '')),
        );
        if (index === -1) return true;
        const [row] = rows.splice(index, 1);
        data.use_login(
          tx,
          row!.account_id,
          { ...row!, connector_id: login.id, name: login.displayName, auth_type: login.authType },
          now(),
        );
        data.forget_check(tx, row!.account_id);
        return false;
      });
    });
    for (const login of unnamed)
      await client
        .disconnect(login, false)
        .catch((error: unknown) =>
          console.warn('a login without an account could not be removed', String(error)),
        );
  }
  private async check_account(row: AccountRow, login: ConnectorLogin): Promise<void> {
    if (row.mcp_address) await this.runtime.client.read_mcp_tools(row.connector_service, login.id);
    await this.runtime.logins.check(row);
    this.runtime.database.write((tx) => data.mark_checked(tx, row.account_id, this.runtime.now()));
  }
}
