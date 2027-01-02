/** The account in a saved choice of a Ticket, a Manager or The Boss. */
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { is_record } from '../core/records.ts';
import type { AccountLaunchConfiguration } from '../drivers/core/launch_configuration.ts';
import { account_for_start, initial_account, runs_on_first_account } from './index.ts';

type Saved = Pick<AccountLaunchConfiguration, 'employee_backend' | 'employee_account_id'>;

/**
 * A body without the account comes from a client that does not know accounts. It keeps the saved
 * account while the program stays the same. The menu of a cloud computer shows no account, so a
 * choice there means the first one.
 */
export function account_choice(
  sql: ReadSql,
  named: unknown,
  program: string,
  saved: Saved | null,
  runs_on?: string,
): string {
  const kept = saved?.employee_backend === program ? saved.employee_account_id : null;
  if (named === undefined && kept !== null)
    return runs_on !== undefined && runs_on_first_account(sql, runs_on) ? program : kept;
  if (named == null) return initial_account(sql, program, runs_on);
  if (typeof named !== 'string')
    throw new PlannerError('validation', 'employee_account_id must be an account ID or null');
  // A person can still change the model of a choice whose account was removed.
  if (named !== kept) require_account(sql, program, named, runs_on);
  return named;
}
export function require_account(
  sql: ReadSql,
  program: string,
  account_id: string | null,
  runs_on?: string,
): void {
  if (!account_id) throw new PlannerError('validation', `Choose an account for ${program}.`);
  const answer = account_for_start(sql, {
    program,
    account_id,
    runs_on,
  });
  if ('refusal' in answer)
    throw new PlannerError('validation', answer.refusal, { employee_account_id: account_id });
}
/** What an older client opened, with the account that it did not send back. */
export function with_saved_account(edited_from: unknown, saved: Saved): unknown {
  return is_record(edited_from) && !('employee_account_id' in edited_from)
    ? { ...edited_from, employee_account_id: saved.employee_account_id }
    : edited_from;
}
