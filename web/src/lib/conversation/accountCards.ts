import { limitHasReset } from "../usage/usageAccounts";
import type { BackendAccount, BackendSnapshot, BackendUsageWindow, ConversationBackendKey } from "./wire";

/** One card for each account. The ID of the first account is the key of its program, so an account
 *  ID also names the row of a program that has one account. */
export type AccountCard = BackendSnapshot & Pick<BackendAccount, "account_id" | "is_default"> & {
  /** Null while its program has one account: then nobody sees a name. */
  account_name: string | null;
};

export function accountCards(cards: readonly BackendSnapshot[]): AccountCard[] {
  return cards.flatMap((card): AccountCard[] => card.accounts?.length
    ? card.accounts.map(({ name, ...account }) => ({ ...card, model_read: undefined, ...account, account_name: name }))
    : [{ ...card, account_id: card.backend_key, is_default: true, account_name: null }]);
}

/** The account that a choice names, or the default one. */
export function chosenAccountId(cards: readonly BackendSnapshot[], program: ConversationBackendKey, accountId: string | null | undefined): string {
  return accountId ?? cards.find(card => card.backend_key === program)?.accounts?.find(account => account.is_default)?.account_id ?? program;
}

export function severalAccounts(cards: readonly BackendSnapshot[]): boolean {
  return cards.some(card => card.accounts?.length);
}

/** The limit that stops the account first. A limit that has reset waits for a new reading, so it says nothing. */
export function lowestLimit(windows: readonly BackendUsageWindow[], now = Date.now()): BackendUsageWindow | null {
  return windows.filter(window => !limitHasReset(window.resets_at, now))
    .reduce<BackendUsageWindow | null>((least, window) => least === null || window.remaining_percent < least.remaining_percent ? window : least, null);
}

/** How much an account has left. Null when it reports nothing. */
export function leftText(card: Pick<BackendSnapshot, "cached_usage"> | null | undefined): string | null {
  const limit = lowestLimit(card?.cached_usage?.windows ?? []);
  return limit === null ? null : `${limit.remaining_percent}% left`;
}

/** The line below the name of an account in a menu: why it cannot be chosen, or how much it has left. */
export function accountDetail(card: AccountCard): string | undefined {
  if (!card.readiness.selectable)
    return card.readiness.login.state === "signed_out" ? "Not signed in" : card.readiness.reason ?? undefined;
  return leftText(card) ?? undefined;
}
