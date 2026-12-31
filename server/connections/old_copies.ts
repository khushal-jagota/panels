/** The servers of connected services that agent programs still have in the files of a person. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { OldCopyAccounts } from '../executor/wire.generated.ts';
import { copied_marks } from './accounts/logic/account_identity.ts';
import type { FoundConnectionItem, OldCopyView } from './found_contracts.ts';
import { old_copy_of } from './service_match.ts';
import type { SavedAccount } from './service_match.ts';

interface Account extends SavedAccount {
  readonly on: boolean;
}
/** A signed-out account counts too. Only Disconnect gives the old copy back. */
export function old_copy_accounts(sql: ReadSql): Account[] {
  const rows = sql.all<{ service: string; provider_account_id: string | null; is_on: number }>(
    `SELECT service, provider_account_id,
      max(old_copies_on) OVER (PARTITION BY service) AS is_on FROM connection_accounts`,
  );
  return rows.map(({ service, provider_account_id, is_on }) => ({
    ...{ service, copied_from: copied_marks(provider_account_id), on: is_on === 1 },
  }));
}
export function keep_old_copies(tx: TransactionSql, service: string, on: boolean): boolean {
  return (
    tx.run('UPDATE connection_accounts SET old_copies_on=? WHERE service=?', [on ? 1 : 0, service])
      .changes > 0
  );
}
/** What a computer needs to know before a run: the services whose old copies go off. */
export const switched_off = (sql: ReadSql, machine_id: string): OldCopyAccounts => ({
  machine_id,
  accounts: old_copy_accounts(sql)
    .filter(({ on }) => !on)
    .map(({ service, copied_from }) => ({ service, copied_from: [...copied_from] })),
});

export function old_copy_views(
  found: readonly { readonly machine_id: string; readonly item: FoundConnectionItem }[],
  accounts: readonly Account[],
): Record<string, OldCopyView> {
  const lists = { off: [], refused: [], tools_refused: [], stays: [] };
  const views: Record<string, OldCopyView> = {};
  for (const { machine_id, item } of found) {
    if (item.kind === 'account_tool') continue;
    // An older computer has no way to switch, so its agents still use the old copy.
    const way = item.old_copy ?? 'stays';
    const account = way === 'not_loaded' ? undefined : old_copy_of(item, machine_id, accounts);
    if (!account || way === 'not_loaded') continue;
    const view = views[account.service] ?? { ...lists, on: account.on, in_a_run: false };
    views[account.service] = {
      ...view,
      [way]: [...new Set([...view[way], item.program])],
      in_a_run: view.in_a_run || (item.in_a_run === true && way !== 'stays'),
    };
  }
  return views;
}
