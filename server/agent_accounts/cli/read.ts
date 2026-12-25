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
/** Also the removed ones, because a record can still name them. */
async function names_by_id(inv: Invocation): Promise<Map<string, string>> {
  const { accounts, removed_accounts = [] } = await send(inv, 'GET', '/api/agent-accounts');
  return new Map(
    [...accounts, ...removed_accounts].map((one: NamedAccount) => [one.account_id, one.name]),
  );
}
/** The name of the account that a record holds. Null: nobody named one. */
export async function account_name(
  inv: Invocation,
  account_id: string | null | undefined,
): Promise<string | null> {
  if (account_id == null) return null;
  return (await names_by_id(inv)).get(account_id) ?? account_id;
}
/** A reviewing agent in words: `claude@<account ID>/model/` becomes `claude@Work/model/`. */
export async function with_account_names(inv: Invocation, reviewer: string): Promise<string> {
  const id = /@([^\s/@]+)\//.exec(reviewer)?.[1];
  return id === undefined
    ? reviewer
    : reviewer.replace(`@${id}/`, `@${await account_name(inv, id)}/`);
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
