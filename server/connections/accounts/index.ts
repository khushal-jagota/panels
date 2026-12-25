/** The accounts of connected services: connect, sign in, renew, check and disconnect. */
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { EventMutation } from '../../conversation/record/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { RequestContext } from '../../core/contracts.ts';
import { NotTaken } from '../../core/http/not_taken.ts';
import type { Database, ReadSql } from '../../core/database/contracts.ts';
import { origin_conversation } from '../../request_cards/origin.ts';
import type {
  ConnectAttempt,
  ConnectionAccount,
  ConnectStarted,
} from '../../shared/connections.ts';
import type { ConnectionCard } from '../../shared/conversationView.ts';
import type { ConnectionCards } from '../cards/index.ts';
import { CHECK_INTERVAL_SECONDS, CONNECT_ATTEMPT_SECONDS } from '../configuration.ts';
import { login_state } from '../connector/client.ts';
import type {
  ConnectorAuth,
  ConnectorClient,
  ConnectorFailure,
  ConnectorLogin,
  ConnectorOutcome,
} from '../connector/client.ts';
import type { ProgramSignIn, ShortCodeAttempt, SignInAsked } from '../contracts.ts';
import type { Permissions, Permit } from '../permissions/index.ts';
import * as data from './data.ts';
import type { AccountRow } from './data.ts';
import { own_account_id } from './logic/account_identity.ts';
import { check_tool } from './logic/check_tool.ts';

interface Attempt {
  /** A sign-in with a short code. The connector has no part in it. */
  short_code: ShortCodeAttempt | null;
  /** The mark that the service sends back with the person. */
  oauth_state: string | null;
  /** The iPhone app opened the sign-in, so the last page sends the person back to it. */
  from_iphone: boolean;
  started: ConnectStarted;
  service: string;
  connector_service: string;
  mcp_address: string | null;
  target: string | null;
  /** The ID and secret that the person made at the service. */
  setup: Record<string, string> | null;
  result: ConnectAttempt | null;
  finishing: Promise<void> | null;
}
const SHORT_CODE = 'short_code';
const SHORT_CODE_POLL_MILLISECONDS = 2000;
const KEY_REFUSED = 'The service did not accept this key.';
const invalid = (message: string): PlannerError => new PlannerError('validation', message);

export interface AccountsRuntime {
  readonly database: Database;
  readonly client: ConnectorClient;
  readonly cards: ConnectionCards;
  readonly permissions: Permissions;
  now(): number;
  /** What a service is called, and its MCP address when it signs in through one. */
  service(service: string): { name: string; mcp_address: string | null; google: boolean };
  /** The services whose own program needs the login too. */
  readonly programs: Readonly<Record<string, ProgramSignIn>>;
  /** By its ID in the connector. */
  renewable_logins(): ReadonlyMap<string, { ends_at: number; lifetime: number }>;
  seal(text: string): string;
  unseal(sealed: string): string | null;
}

export class Accounts {
  private readonly runtime: AccountsRuntime;
  /** A sign-in lasts ten minutes. If the home restarts, the person starts it again. */
  private readonly attempts = new Map<string, Attempt>();
  /** New logins that no account names yet. */
  private connecting = 0;
  constructor(runtime: AccountsRuntime) {
    this.runtime = runtime;
  }

  private program(service: string): ProgramSignIn | null {
    const { programs } = this.runtime;
    return Object.hasOwn(programs, service) ? programs[service]! : null;
  }
  list(): ConnectionAccount[] {
    const { database, permissions } = this.runtime;
    return database.read((sql) =>
      data
        .list_accounts(sql)
        .map((row) =>
          data.public_account(
            row,
            permissions.permission(sql, row.account_id),
            permissions.scripts(sql, row.account_id),
          ),
        ),
    );
  }
  show(account_id: string): ConnectionAccount {
    const { database, permissions } = this.runtime;
    return database.read((sql) =>
      data.public_account(
        data.read_account(sql, account_id),
        permissions.permission(sql, account_id),
        permissions.scripts(sql, account_id),
      ),
    );
  }
  /** An agent names an account by its ID, its address or its service. */
  find(named: string): AccountRow {
    return this.runtime.database.read((sql) => data.resolve_account(sql, named));
  }
  /** The one way to a login. It uses the permit up. */
  login_for(permit: Permit): AccountRow {
    const row = this.runtime.database.read((sql) => data.read_account(sql, permit.account_id));
    if (row.state !== 'active') throw invalid(`${row.service_name} is signed out.`);
    // Last, because a used permit says that the action can have happened.
    this.runtime.permissions.redeem(permit);
    return row;
  }
  /** The login itself, for a program that adds it to its own requests. It uses the permit up. */
  program_login_for(permit: Permit): string {
    const row = this.login_for(permit);
    const login = this.program_login(row);
    if (login === null) throw invalid(`The login of ${row.service_name} cannot be read.`);
    return login;
  }
  /** Shows the account as signed out, and "Sign in again". */
  mark_signed_out(account_id: string): void {
    this.runtime.database.write((tx) => data.stop_account(tx, account_id, this.runtime.now()));
  }

  /** Stops the account only when its login is dead. One refusal can be about one calendar. */
  async heard(row: AccountRow, outcome: ConnectorOutcome): Promise<void> {
    const state = login_state(outcome);
    if (state === 'works') return;
    if (state === 'unsure' && !outcome.ok && !(await this.login_is_refused(row, outcome))) return;
    this.runtime.database.write((tx) => {
      // A new sign-in can have replaced the login during the call.
      if (data.find_account(tx, row.account_id)?.connector_id === row.connector_id)
        data.stop_account(tx, row.account_id, this.runtime.now());
    });
  }

  /**
   * Renews each of these accounts when less than half of its time is left, so that a copy of its
   * login on another machine works for long after the home goes away.
   */
  async renew_early(account_ids: ReadonlySet<string>): Promise<void> {
    const { database, client } = this.runtime;
    const logins = this.runtime.renewable_logins();
    for (const row of database.read(data.list_accounts)) {
      const login = row.state === 'active' && logins.get(row.connector_id!);
      if (!login || !account_ids.has(row.account_id)) continue;
      if (login.ends_at - this.runtime.now() * 1000 >= login.lifetime / 2) continue;
      try {
        await this.heard(
          row,
          await client.renew(row.connector_service, row.connector_id!, login.ends_at),
        );
      } catch (error) {
        console.warn('one login was not renewed early', row.service, String(error));
      }
    }
  }

  /** Asks the service with a small read. Without one, only its 401 says that the login is dead. */
  private async login_is_refused(row: AccountRow, refused: ConnectorFailure): Promise<boolean> {
    try {
      const outcome = await this.small_read(row);
      return outcome === null ? refused.status === 401 : login_state(outcome) !== 'works';
    } catch (error) {
      console.warn('one connection check did not finish', row.service, String(error));
      return false;
    }
  }

  /** Null if the service has no read that is safe to call alone. */
  private async small_read({
    account_id,
    connector_service,
    mcp_address,
  }: AccountRow): Promise<ConnectorOutcome | null> {
    const { client, permissions } = this.runtime;
    const tool = check_tool(await client.tools(connector_service, mcp_address !== null));
    if (tool === null) return null;
    const { connector_id } = this.login_for(
      await permissions.for_regular_staff(account_id, [tool], {}),
    );
    return await client.run(connector_service, tool, connector_id!, {});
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
    return await cards.record(origin, (tx): EventMutation<SignInAsked> => {
      const conversation = origin_conversation(tx, ctx);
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
    const ways = await this.runtime.client.setup(service);
    // Its program takes one key. It cannot use a login that the connector makes in its own way.
    return this.program(service) ? ways.filter(({ type }) => type === 'api_key') : ways;
  }
  async start_sign_in(
    request: {
      service: string;
      account_id: string | null;
      mcp_address: string | null;
      client: Record<string, string> | null;
      /** Uses the setup of this account again. */
      setup_of: string | null;
      from_iphone: boolean;
    },
    public_origin: string,
  ): Promise<ConnectStarted> {
    const { client } = this.runtime;
    const now = this.runtime.now();
    for (const [id, attempt] of this.attempts)
      if (attempt.started.expires_at + CONNECT_ATTEMPT_SECONDS < now) this.attempts.delete(id);
    const program = this.program(request.service);
    if (program) return await this.start_short_code(program, request);
    const setup =
      request.client ??
      this.saved_setup(
        request.setup_of ??
          request.account_id ??
          (this.runtime.service(request.service).google
            ? undefined
            : this.saved_setups(request.service)[0]?.account_id),
      );
    const mcp_address = setup
      ? null
      : (request.mcp_address ??
        this.saved_address(request.account_id) ??
        this.runtime.service(request.service).mcp_address);
    const connector_service = mcp_address
      ? await client.mcp_service(mcp_address, { auth: 'oauth2', public_origin })
      : request.service;
    if (setup) await client.save_client(connector_service, setup);
    const begun = await client.start_sign_in(connector_service, public_origin);
    const started: ConnectStarted = {
      attempt_id: begun.connectionRequestId,
      sign_in_url: begun.authorizationUrl,
      expires_at: now + CONNECT_ATTEMPT_SECONDS,
    };
    this.attempts.set(started.attempt_id, {
      started,
      short_code: null,
      oauth_state: new URL(begun.authorizationUrl).searchParams.get('state'),
      from_iphone: request.from_iphone,
      service: request.service,
      connector_service,
      mcp_address,
      target: request.account_id,
      setup,
      result: null,
      finishing: null,
    });
    return started;
  }
  private async start_short_code(
    program: ProgramSignIn,
    request: { service: string; account_id: string | null; from_iphone: boolean },
  ): Promise<ConnectStarted> {
    const short_code = await program.start_sign_in();
    const { user_code, sign_in_url, expires_at } = short_code;
    const started: ConnectStarted = {
      attempt_id: randomUUID(),
      sign_in_url,
      user_code,
      expires_at,
    };
    this.attempts.set(started.attempt_id, {
      started,
      short_code,
      oauth_state: null,
      from_iphone: request.from_iphone,
      service: request.service,
      connector_service: request.service,
      mcp_address: null,
      target: request.account_id,
      setup: null,
      result: null,
      finishing: null,
    });
    void this.follow(started.attempt_id);
    return started;
  }
  /** The person can close the app before they type the code, and the sign-in must still count. */
  private async follow(attempt_id: string): Promise<void> {
    for (;;) {
      await delay(SHORT_CODE_POLL_MILLISECONDS, undefined, { ref: false });
      try {
        if ((await this.attempt(attempt_id)).state !== 'waiting') return;
      } catch (error) {
        console.warn('a sign-in did not finish', error instanceof Error ? error.name : '');
        return;
      }
    }
  }
  async connect_with_fields(request: {
    service: string;
    account_id: string | null;
    mcp_address: string | null;
    auth_type: 'api_key' | 'custom_credential';
    fields: Record<string, string>;
  }): Promise<ConnectionAccount> {
    const { client } = this.runtime;
    const has_program = this.program(request.service) !== null;
    if (has_program && request.auth_type !== 'api_key') throw invalid('This service takes a key.');
    this.connecting += 1;
    const connected = this.runtime.cards.shield_operation(async () => {
      // A listed service takes a key itself. Only a service that a person added needs its address.
      const mcp_address = request.mcp_address ?? this.saved_address(request.account_id);
      const connector_service = mcp_address
        ? await client.mcp_service(mcp_address, { auth: 'headers' })
        : request.service;
      const connecting = mcp_address
        ? client.connect_with_mcp_key(connector_service, request.fields.apiKey ?? '')
        : request.auth_type === 'api_key'
          ? client.connect_with_key(connector_service, request.fields)
          : client.connect_with_fields(connector_service, request.fields);
      const login = await connecting.catch((error: unknown) => {
        // The service can repeat the key in its own words.
        if (
          error instanceof PlannerError &&
          error.detail.connector_code === 'credential_verification_failed'
        )
          throw invalid(KEY_REFUSED);
        throw error;
      });
      // The connector saves a key for an address without a try.
      if (mcp_address && !(await client.read_mcp_tools(connector_service, login.id))) {
        await client.disconnect(login, false);
        throw invalid(KEY_REFUSED);
      }
      return await this.adopt(
        { ...request, connector_service, mcp_address, target: request.account_id, setup: null },
        login.id,
        has_program ? { auth_type: request.auth_type, login: request.fields.apiKey! } : null,
      );
    });
    return await connected.finally(() => (this.connecting -= 1));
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
    const attempt_id = attempt.started.attempt_id;
    const done = (
      state: ConnectAttempt['state'],
      account_id: string | null = null,
      message?: string,
    ): void => {
      attempt.result = { attempt_id, state, account_id, ...(message ? { message } : {}) };
    };
    if (attempt.short_code) {
      const answer = await attempt.short_code.poll();
      if (answer.state === 'approved') {
        const { id } = await this.runtime.client.connect_with_key(attempt.connector_service, {
          apiKey: answer.login,
        });
        const account = await this.adopt(attempt, id, {
          auth_type: SHORT_CODE,
          login: answer.login,
        });
        return done('connected', account.account_id);
      }
      if (answer.state === 'failed')
        done(
          attempt.started.expires_at <= this.runtime.now() ? 'timed_out' : 'failed',
          null,
          answer.message,
        );
      return;
    }
    const request = await this.runtime.client.sign_in(attempt_id);
    if (request.status === 'connected' && request.appId) {
      const account = await this.adopt(attempt, request.appId);
      return done('connected', account.account_id);
    }
    if (request.status === 'expired' || attempt.started.expires_at <= this.runtime.now())
      return done('timed_out');
    if (request.status === 'failed')
      return done(/denied/i.test(request.errorMessage ?? '') ? 'not_approved' : 'failed');
  }
  /** The browser comes back from the service. */
  async finish_sign_in(
    query: string,
    public_origin: string,
  ): Promise<{ connected: boolean; from_iphone: boolean }> {
    const state = new URLSearchParams(query).get('state');
    const [attempt_id, attempt] =
      [...this.attempts].find(([, { oauth_state }]) => state !== null && oauth_state === state) ??
      [];
    const from_iphone = attempt?.from_iphone ?? false;
    try {
      // A move copies the logins during a pause, so a login that is saved then is lost.
      return await this.runtime.cards.shield_operation(async () => {
        await this.runtime.client.finish_sign_in(query, public_origin);
        const result = attempt_id ? await this.attempt(attempt_id) : null;
        return { connected: result?.state === 'connected', from_iphone };
      });
    } catch (error) {
      if (error instanceof NotTaken) throw error;
      console.warn('a sign-in did not finish', error instanceof Error ? error.name : '');
      return { connected: false, from_iphone };
    }
  }
  /** Gives a new login to the account that it belongs to, or makes a new account. */
  private async adopt(
    {
      service,
      connector_service,
      mcp_address,
      target,
      setup,
    }: Pick<Attempt, 'service' | 'connector_service' | 'mcp_address' | 'target' | 'setup'>,
    login_id: string,
    for_program: { auth_type: string; login: string } | null = null,
  ): Promise<ConnectionAccount> {
    const { client, database, cards, permissions, now } = this.runtime;
    const known = this.runtime.service(service);
    const login = await client.login(login_id);
    if (mcp_address) await client.read_mcp_tools(connector_service, login.id);
    const provider_account_id = own_account_id(login);
    const next = {
      connector_service,
      mcp_address,
      connector_id: login.id,
      provider_account_id,
      // People and agents choose between accounts of a program by the name that the service knows.
      name: provider_account_id && (for_program ? provider_account_id : login.displayName),
      auth_type: for_program?.auth_type ?? login.authType,
      sealed_setup: setup && this.runtime.seal(JSON.stringify(setup)),
      sealed_login: for_program && this.runtime.seal(for_program.login),
    };
    const account_of = (rows: AccountRow[]): { current?: AccountRow; is_same: boolean } => {
      const same =
        provider_account_id === null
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
      return {
        current: same ?? (unverified ? asked : undefined) ?? never_used,
        is_same: same !== undefined,
      };
    };
    const of_service = (sql: ReadSql) =>
      data.list_accounts(sql).filter((row) => row.service === service);
    // This can be another person's account. The account stops first, so no old answer reaches it.
    const stopped = database.write((tx) => {
      const { current, is_same } = account_of(of_service(tx));
      if (!current || is_same) return null;
      permissions.end_trust(tx, current.account_id);
      data.stop_account(tx, current.account_id, now());
      return current.account_id;
    });
    if (stopped)
      await cards.close_for_account(
        stopped,
        `The User signed in to ${known.name} again, and it can be another account. So this did not happen. Look at the account before you ask again.`,
      );
    const { row, replaced } = database.write((tx) => {
      const { current } = account_of(of_service(tx));
      if (current) {
        data.use_login(tx, current.account_id, next, now());
        return {
          row: data.read_account(tx, current.account_id),
          replaced: current.connector_id === login.id ? null : current,
        };
      }
      const created = {
        account_id: randomUUID(),
        service,
        service_name: known.name,
        ...next,
        ...permissions.starting(service),
        state: 'active' as const,
        stopped_at: null,
        checked_at: now(),
        created_at: now(),
        updated_at: now(),
      };
      data.insert_account(tx, created);
      return { row: created, replaced: null };
    });
    if (replaced) {
      if (replaced.connector_id) await this.forget_login(replaced.connector_id);
      if (this.program_login(replaced) !== for_program?.login) await this.end_login(replaced);
    }
    await cards.close(
      (card) =>
        card.type === 'sign_in' &&
        card.service === service &&
        (card.account_id === null || card.account_id === row.account_id),
      `${row.service_name} is connected. Continue the work.`,
      (body) => {
        body.state = 'connected';
        if (body.card.type === 'sign_in') body.card.account_id = row.account_id;
      },
    );
    return this.show(row.account_id);
  }
  /** The account no longer uses this login, so a failure here changes nothing for the person. */
  private async forget_login(connector_id: string): Promise<void> {
    try {
      const login = (await this.runtime.client.logins()).find(({ id }) => id === connector_id);
      if (login) await this.runtime.client.disconnect(login, false);
    } catch (error) {
      console.warn('an old connection login could not be removed', String(error));
    }
  }
  private program_login(row: AccountRow): string | null {
    return row.sealed_login && this.runtime.unseal(row.sealed_login);
  }
  /** Null when there is nothing to end. A key belongs to the person, so only they can end it. */
  private async end_login(row: AccountRow): Promise<boolean | null> {
    const login = row.auth_type === SHORT_CODE ? this.program_login(row) : null;
    const program = this.program(row.service);
    return login !== null && program ? await program.end_login(login) : null;
  }
  /** `ended` is false when the service did not confirm that the login ended there too. */
  async disconnect(account_id: string): Promise<{ ended: boolean | null }> {
    return await this.runtime.cards.shield_operation(async () => {
      const row = this.runtime.database.read((sql) => data.read_account(sql, account_id));
      // Its program must stop now, also if the connector does not answer.
      if (row.sealed_login) this.mark_signed_out(account_id);
      if (row.connector_id) {
        const logins = await this.runtime.client.logins();
        const login = logins.find(({ id }) => id === row.connector_id);
        const person = login && own_account_id(login);
        const shared = logins.some(
          (other) => other !== login && person !== null && own_account_id(other) === person,
        );
        if (login) await this.runtime.client.disconnect(login, !shared);
      }
      this.runtime.database.write((tx) => data.delete_account(tx, account_id));
      await this.runtime.cards.close_for_account(
        account_id,
        `The User disconnected ${row.service_name}, so this did not happen.`,
      );
      return { ended: await this.end_login(row) };
    });
  }

  // Checks

  /** The logins can be older or newer than the restored accounts, so an earlier check says nothing. */
  after_restore(restored_at: number): void {
    this.runtime.database.write((tx) => data.forget_checks(tx, restored_at));
  }
  /** A home without accounts does not start the connector, except after a restore. */
  async check(restored = false): Promise<void> {
    const { database, client, now } = this.runtime;
    if (!restored && database.read((sql) => data.list_accounts(sql)).length === 0) return;
    const saved = await client.logins();
    await this.settle_unnamed_logins(saved);
    const logins = new Map(saved.map((login) => [login.id, login]));
    const rows = database.read((sql) =>
      data.list_accounts(sql).filter((row) => row.state === 'active'),
    );
    for (const row of rows) {
      const login = row.connector_id ? logins.get(row.connector_id) : undefined;
      if (!login || login.status !== 'active') {
        this.runtime.database.write((tx) => data.stop_account(tx, row.account_id, now()));
        continue;
      }
      if (row.checked_at !== null && row.checked_at > now() - CHECK_INTERVAL_SECONDS) continue;
      await this.check_account(row, login).catch((error: unknown) =>
        console.warn('one connection check did not finish', row.service, String(error)),
      );
    }
  }
  /**
   * After a restore or a stop in the middle of a sign-in, no account names a login. It goes to the
   * signed-out account of the same person. Without one it is removed.
   */
  private async settle_unnamed_logins(logins: ConnectorLogin[]): Promise<void> {
    const { database, client, now } = this.runtime;
    const signing_in = [...this.attempts.values()].some(
      ({ result, finishing, started }) =>
        finishing !== null || (result === null && started.expires_at > now()),
    );
    if (signing_in || this.connecting > 0) return;
    const works = new Set(logins.filter(({ status }) => status === 'active').map(({ id }) => id));
    const unnamed = database.write((tx) => {
      const rows = data.list_accounts(tx);
      const named = new Set(rows.map((row) => row.connector_id));
      return logins.filter((login) => {
        if (named.has(login.id)) return false;
        // The programs of a service use the sealed login of the account, which a lost login lacks.
        if (this.program(login.service)) return true;
        const person = own_account_id(login);
        const index = rows.findIndex(
          (row) =>
            person !== null &&
            works.has(login.id) &&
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
  /** A service without a small read waits for its next use. */
  private async check_account(row: AccountRow, login: ConnectorLogin): Promise<void> {
    if (row.mcp_address) await this.runtime.client.read_mcp_tools(row.connector_service, login.id);
    const outcome = await this.small_read(row);
    if (outcome) await this.heard(row, outcome);
    this.runtime.database.write((tx) => data.mark_checked(tx, row.account_id, this.runtime.now()));
  }
}
