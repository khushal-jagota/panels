import { fetchJson } from "../api";
import { ageText } from "../age";

export type UsageAccountFailure = {
  readonly outcome: "unavailable" | "unauthenticated" | "failed";
  readonly reason: string;
  readonly detail: string | null;
  readonly failed_at: string;
};
export type UsageAccountWindow = {
  readonly id: string;
  readonly kind: "five_hour" | "seven_day";
  readonly label: string;
  readonly used_percent: number;
  readonly remaining_percent: number;
  readonly resets_at: string | null;
  readonly model_scope: string | null;
};
export type UsageAccount = {
  readonly account_key: string;
  readonly backend_key: string;
  readonly account_label: string | null;
  /** The names of the person's accounts with this login, only while the program has several. */
  readonly account_names?: readonly string[];
  readonly plan: string | null;
  readonly observed_at: string | null;
  readonly windows: readonly UsageAccountWindow[];
  readonly checking: boolean;
  readonly failure: UsageAccountFailure | null;
};
export type UsageAccounts = {
  readonly refresh: { readonly running: boolean; readonly accounts_checking: number; readonly accounts_in_run: number };
  readonly observed_at: string | null;
  readonly accounts: readonly UsageAccount[];
};

/** Who an entry is for: the name of the account, or the login while its program has one account. */
export function usageAccountName(account: Pick<UsageAccount, "account_label" | "account_names">): string | null {
  return account.account_names?.length ? account.account_names.join(" and ") : account.account_label;
}

export function refreshUsageAccounts(): Promise<UsageAccounts> {
  return fetchJson("/api/conversation/usage/refresh", { method: "POST" });
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** What a limit shows from its reset time until the next reading, when nobody knows its percent. */
export const RESET_LIMIT = { time: "reset", percent: "—", spoken: "This limit has reset. No new reading yet." } as const;
export function limitHasReset(resetsAt: string | null, now: number): boolean {
  return resetsAt !== null && Date.parse(resetsAt) <= now;
}
export function resetsIn(resetsAt: string | null, now: number): string {
  if (resetsAt === null) return "";
  const left = Math.max(0, Date.parse(resetsAt) - now);
  if (Number.isNaN(left)) return "";
  // Round once, then split, so a reset never reads "20h 60m".
  if (left >= DAY) {
    const hours = Math.round(left / HOUR);
    return hours % 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours / 24}d`;
  }
  const minutes = Math.round(left / MINUTE);
  if (minutes < 60) return `${minutes}m`;
  return minutes % 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes / 60}h`;
}
export function failureNote(account: Pick<UsageAccount, "failure" | "observed_at">, now: number): string | null {
  if (account.failure === null) return null;
  return account.observed_at === null
    ? `Couldn’t refresh: ${account.failure.reason}`
    : `Couldn’t refresh, figures from ${ageText(Date.parse(account.observed_at), now)}`;
}
export function observedLine(value: UsageAccounts, now: number): string {
  if (value.refresh.running)
    return !value.refresh.accounts_in_run ? "Checking…" : `Checking ${value.refresh.accounts_checking} of ${value.refresh.accounts_in_run} accounts…`;
  return value.observed_at === null ? "" : `Observed ${ageText(Date.parse(value.observed_at), now)}`;
}
