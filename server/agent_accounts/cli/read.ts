import type { Invocation } from '../../cli/contracts.ts';
import { CliFailure } from '../../cli/errors.ts';
import { send } from '../../cli/http.ts';

export interface NamedAccount {
  readonly account_id: string;
  readonly program: string;
  readonly name: string;
}
export async function read_accounts(inv: Invocation): Promise<NamedAccount[]> {
  return (await send(inv, 'GET', '/api/agent-accounts')).accounts;
}
/** Only show names to distinguish accounts or identify a removed account. */
export async function account_name(
  inv: Invocation,
  account_id: string | null | undefined,
): Promise<string | null> {
  if (account_id == null) return null;
  const { accounts, removed_accounts = [] } = await send(inv, 'GET', '/api/agent-accounts');
  const current = accounts.find((one: NamedAccount) => one.account_id === account_id);
  if (!current)
    return (
      removed_accounts.find((one: NamedAccount) => one.account_id === account_id)?.name ??
      account_id
    );
  return accounts.some(
    (one: NamedAccount) => one.program === current.program && one.account_id !== account_id,
  )
    ? current.name
    : null;
}
/** A reviewing agent in words: `claude@<account ID>/model/` becomes `claude@Work/model/`. */
export async function with_account_names(inv: Invocation, reviewer: string): Promise<string> {
  const id = /@([^\s/@]+)\//.exec(reviewer)?.[1];
  if (id === undefined) return reviewer;
  const name = await account_name(inv, id);
  return reviewer.replace(`@${id}/`, name === null ? '/' : `@${name}/`);
}
/** Only a certain "signed out" is one. The start of the agent checks each other case. */
export async function signed_out_on(
  inv: Invocation,
  { account_id, program }: NamedAccount,
  machine_id: string,
): Promise<boolean> {
  let cards: any[];
  try {
    const params = { machine_id };
    cards = (await send(inv, 'GET', '/api/conversation/backends', { params })).backends;
  } catch (error) {
    if (error instanceof CliFailure) return false;
    throw error;
  }
  const card = cards.find((one) => one.backend_key === program);
  const account = card?.accounts?.find((one: NamedAccount) => one.account_id === account_id);
  return (account ?? card)?.readiness?.login?.state === 'signed_out';
}
export async function machine_name(inv: Invocation, machine_id: string): Promise<string> {
  const { machines } = await send(inv, 'GET', '/api/machines');
  return machines.find((one: any) => one.machine_id === machine_id)?.name ?? machine_id;
}
