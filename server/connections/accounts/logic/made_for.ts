/** The login that a decision was made for. An account keeps its ID when it gets another login. */
import { PlannerError } from '../../../core/contracts.ts';
import type { AccountRow } from '../data.ts';

export type MadeFor = Pick<AccountRow, 'provider_account_id' | 'connector_id' | 'sealed_login'>;

/** An account that only the home uses has no login in the connector, so both must be equal. */
export const is_same_login = (one: MadeFor, other: MadeFor): boolean =>
  one.connector_id === other.connector_id && one.sealed_login === other.sealed_login;
/** Another login is good only if the service says that it is the same person. */
export const fits = (made_for: MadeFor, row: MadeFor): boolean =>
  is_same_login(made_for, row) ||
  (made_for.provider_account_id !== null &&
    made_for.provider_account_id === row.provider_account_id);
export const signed_in_again = (service_name: string): string =>
  `The User signed in to ${service_name} again, and it can be another account. So this did not happen. Look at the account before you ask again.`;
/** Null fits no login: the account was gone when the decision was made. */
export function check_login(made_for: MadeFor | null, row: AccountRow): void {
  if (row.state !== 'active')
    throw new PlannerError('validation', `${row.service_name} is signed out.`);
  if (made_for === null || !fits(made_for, row))
    throw new PlannerError('validation', signed_in_again(row.service_name));
}
