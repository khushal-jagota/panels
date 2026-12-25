/** The one way to a login, and the one judge of a login that a service refused. */
import { PlannerError } from '../../core/contracts.ts';
import type { Database } from '../../core/database/contracts.ts';
import type { ConnectionCards } from '../cards/index.ts';
import { login_state } from '../connector/client.ts';
import type { ConnectorOutcome } from '../connector/client.ts';
import type { Permissions, Permit } from '../permissions/index.ts';
import * as data from './data.ts';
import type { AccountRow } from './data.ts';
import type { WaysToSignIn } from './ways/contracts.ts';

export interface LoginsRuntime {
  readonly database: Database;
  readonly cards: Pick<ConnectionCards, 'shield_operation'>;
  readonly permissions: Pick<Permissions, 'redeem'>;
  ways(service: string): WaysToSignIn;
  unseal(sealed: string): string | null;
  now(): number;
}
export class Logins {
  private readonly runtime: LoginsRuntime;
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
  open_own(permit: Permit): { row: AccountRow; login: string } {
    const row = this.active(permit);
    const login = this.own_login(row);
    if (login === null)
      throw new PlannerError('validation', `The login of ${row.service_name} cannot be read.`);
    this.runtime.permissions.redeem(permit);
    return { row, login };
  }
  own_login(row: AccountRow): string | null {
    return row.sealed_login && this.runtime.unseal(row.sealed_login);
  }
  private active({ account_id }: Permit): AccountRow {
    const row = this.runtime.database.read((sql) => data.read_account(sql, account_id));
    if (row.state !== 'active')
      throw new PlannerError('validation', `${row.service_name} is signed out.`);
    return row;
  }

  /** True when this answer came from a dead login. The account then shows "Signed out". */
  async heard(row: AccountRow, outcome: ConnectorOutcome): Promise<boolean> {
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
    return now?.state !== 'active' || now.connector_id !== row.connector_id;
  }
  /**
   * Stops the account only if it still has this login. `use` holds no write permit while its action
   * runs, so this takes one.
   */
  async stop(row: AccountRow): Promise<void> {
    await this.runtime.cards.shield_operation(async () =>
      this.runtime.database.write((tx) => {
        if (data.find_account(tx, row.account_id)?.connector_id === row.connector_id)
          data.stop_account(tx, row.account_id, this.runtime.now());
      }),
    );
  }
}
