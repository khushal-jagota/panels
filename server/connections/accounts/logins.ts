/** The one way to a login, and the one judge of a login that a service refused. */
import type { DisabledGoogleApi } from '../../shared/connections.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { Database } from '../../core/database/contracts.ts';
import type { ConnectionCards } from '../cards/index.ts';
import { login_state } from '../connector/client.ts';
import type { ConnectorOutcome } from '../connector/client.ts';
import type { Permissions, Permit } from '../permissions/index.ts';
import * as data from './data.ts';
import type { AccountRow } from './data.ts';
import { check_login, fits, is_same_login } from './logic/made_for.ts';
import type { WaysToSignIn } from './ways/contracts.ts';

export interface LoginsRuntime {
  readonly database: Database;
  readonly cards: Pick<ConnectionCards, 'shield_operation'>;
  readonly permissions: Pick<Permissions, 'made_for' | 'redeem'>;
  ways(service: string): WaysToSignIn;
  seal(text: string): string;
  unseal(sealed: string): string | null;
  now(): number;
}
interface OpenLogin {
  readonly row: AccountRow;
  readonly login: string;
}
export class Logins {
  private readonly runtime: LoginsRuntime;
  private readonly renewals = new Map<string, Promise<OpenLogin | null>>();
  constructor(runtime: LoginsRuntime) {
    this.runtime = runtime;
  }
  /** For the connector, which keeps the login itself. It uses the permit up. */
  open(permit: Permit): AccountRow {
    const row = this.active(permit);
    // Last, because a used permit says that the action can have happened.
    this.runtime.permissions.redeem(permit);
    return row;
  }
  /** For a program that adds the login to its own requests. It uses the permit up. */
  open_own(permit: Permit): OpenLogin {
    const row = this.active(permit);
    const login = this.own_login(row);
    if (login === null)
      throw new PlannerError('validation', `The login of ${row.service_name} cannot be read.`);
    this.runtime.permissions.redeem(permit);
    return { row, login };
  }
  own_login(row: Pick<AccountRow, 'sealed_login'>): string | null {
    return row.sealed_login && this.runtime.unseal(row.sealed_login);
  }
  /** Nothing waits between this and the use of the login, so the account cannot change there. */
  private active(permit: Permit): AccountRow {
    const row = this.runtime.database.read((sql) => data.read_account(sql, permit.account_id));
    check_login(this.runtime.permissions.made_for(permit), row);
    return row;
  }

  /**
   * The login after this one, when the home renews it itself. Calls at the same time get the same
   * one. Null: there is none for the person of `row`, so the refusal or the login of `row` stands.
   */
  async next(row: AccountRow): Promise<OpenLogin | null> {
    const next = await this.renewal(row);
    return next && fits(row, next.row) ? next : null;
  }
  private async renewal(row: AccountRow): Promise<OpenLogin | null> {
    const { renew } = this.runtime.ways(row.service);
    if (!renew) return null;
    const { account_id } = row;
    const running = this.renewals.get(account_id);
    if (running) return await running;
    const renewal = this.renewed(row, renew).finally(() => this.renewals.delete(account_id));
    this.renewals.set(account_id, renewal);
    return await renewal;
  }
  private async renewed(
    row: AccountRow,
    renew: NonNullable<WaysToSignIn['renew']>,
  ): Promise<OpenLogin | null> {
    const { database, cards, seal, now, ways } = this.runtime;
    const saved = (): AccountRow | undefined => {
      const current = database.read((sql) => data.find_account(sql, row.account_id));
      return current?.state === 'active' ? current : undefined;
    };
    const current = saved();
    const login = current ? this.own_login(current) : null;
    if (!current || login === null) return null;
    if (!is_same_login(current, row)) return { row: current, login };
    const answer = await renew(login);
    if (answer.state === 'ended') await this.stop(current);
    if (answer.state !== 'renewed') return null;
    const sealed_login = seal(answer.login);
    const kept = await cards.shield_operation(async () =>
      database.write((tx) => data.save_renewed_login(tx, current, sealed_login, now())),
    );
    if (kept) return { row: { ...current, sealed_login }, login: answer.login };
    // A person signed in again or disconnected. Nothing names this login now, so it must end.
    await ways(row.service).end({ ...current, sealed_login });
    const newer = saved();
    const newer_login = newer ? this.own_login(newer) : null;
    return newer && newer_login !== null ? { row: newer, login: newer_login } : null;
  }

  /** A notice belongs to one login. A later check can recreate it after a restart. */
  private readonly disabled = new Map<string, { login: string; api: DisabledGoogleApi }>();
  google_api(row: AccountRow): DisabledGoogleApi | undefined {
    const saved = this.disabled.get(row.account_id);
    return row.state === 'active' && saved?.login === row.connector_id ? saved?.api : undefined;
  }
  forget_google_api(account_id: string): void {
    this.disabled.delete(account_id);
  }
  remember_check(row: AccountRow, outcome: ConnectorOutcome): void {
    const api = !outcome.ok ? outcome.google_api : undefined;
    if (!api && (!outcome.ok || !this.google_api(row))) return;
    if (!row.connector_id || this.is_past(row)) return;
    if (api) this.disabled.set(row.account_id, { login: row.connector_id, api });
    else this.disabled.delete(row.account_id);
    this.runtime.database.write((tx) => data.mark_checked(tx, row.account_id, this.runtime.now()));
  }
  /** True when this answer came from a dead login. The account then shows "Signed out". */
  async heard(row: AccountRow, outcome: ConnectorOutcome): Promise<boolean> {
    this.remember_check(row, outcome);
    const state = login_state(outcome);
    if (state === 'works' || outcome.ok) return false;
    if (state === 'unsure' && !(await this.is_dead(row, outcome.status))) return false;
    await this.stop(row);
    return true;
  }
  /** The same for a program, which only knows that the service did not take its login. */
  async refused(row: AccountRow): Promise<boolean> {
    if (!(await this.is_dead(row, 401))) return false;
    await this.stop(row);
    return true;
  }
  /** The daily check. A service without a small read waits for its next use. */
  async check(row: AccountRow): Promise<void> {
    if ((await this.runtime.ways(row.service).works(row)) === false) await this.stop(row);
  }
  /** One refusal can be about one calendar. Without a small read, only a 401 is about the login. */
  private async is_dead(row: AccountRow, status: number | null): Promise<boolean> {
    if (this.is_past(row)) return true;
    try {
      const works = await this.runtime.ways(row.service).works(row);
      return works === null ? status === 401 : !works;
    } catch (error) {
      // Another refusal of the same login can stop the account during this check.
      if (this.is_past(row)) return true;
      console.warn('one connection check did not finish', row.service, String(error));
      return false;
    }
  }
  /** During the action, the account can be stopped or removed, or get a new sign-in. */
  private is_past(row: AccountRow): boolean {
    const now = this.runtime.database.read((sql) => data.find_account(sql, row.account_id));
    return now?.state !== 'active' || !is_same_login(now, row);
  }
  /**
   * Stops the account only if it still has this login. `use` holds no write permit while its action
   * runs, so this takes one.
   */
  async stop(row: AccountRow): Promise<void> {
    await this.runtime.cards.shield_operation(async () =>
      this.runtime.database.write((tx) => {
        const now = data.find_account(tx, row.account_id);
        if (now && is_same_login(now, row))
          data.stop_account(tx, row.account_id, this.runtime.now());
      }),
    );
  }
}
