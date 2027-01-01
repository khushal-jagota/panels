import { visit } from "../pageMove/visit";
import { writable } from "svelte/store";
import type { ConnectionAccount } from "../../../../server/shared/connections";
import { settingsHref } from "../settings/address";
import { sidebarRequests, type SidebarCard } from "../sidebarCards";
import { signInAgain } from "./connect";
import { NO_ACCESS } from "./mac";

const ID = "connections-stopped";
const HIDDEN_KEY = "panels:connections-stopped-hidden";
/** One stop of one account. A later stop of the same account is another one. */
const stop = (account: ConnectionAccount) => `${account.account_id}:${account.google_api?.name ?? account.stopped_at}`;
let hidden: string[] = [];
try { hidden = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]") as string[]; } catch { /* Then the card shows again. */ }

/** The Connections page lights the stopped rows and puts this back to false. */
export const showStopped = writable(false);

/** Keeps the card above Review true to the accounts that wait for a new sign-in or for the Mac. */
export function showStoppedCard(accounts: readonly ConnectionAccount[]): void {
  // A Mac has no time of its stop, so a stop that ended must not hide the next one.
  hidden = hidden.filter(id => !accounts.some(account => account.mac?.access?.disk && id === stop(account)));
  const stopped = accounts.filter(account => account.state === "signed_out" || account.google_api || account.mac?.reading_stopped);
  const shown = stopped.filter(account => !hidden.includes(stop(account)));
  sidebarRequests.update(({ [ID]: _, ...others }) => shown.length ? { ...others, [ID]: card(shown, () => {
    // Only the stops of now, so the saved list stays short.
    hidden = stopped.map(stop);
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(hidden)); } catch { /* Then it hides until the next start. */ }
    showStoppedCard(accounts);
  }) } : others);
}

function card(accounts: readonly ConnectionAccount[], close: () => void): SidebarCard {
  const base = { id: ID, kind: "problem", size: "large", close } as const;
  const [first] = accounts;
  const names = [...new Set(accounts.map(account => account.service_name))];
  if (accounts.some(account => account.google_api)) return {
    ...base, picture: "connections-stopped",
    title: accounts.length === 1 ? `${first!.service_name} needs setup` : `${accounts.length} accounts need attention`,
    line: accounts.length === 1 ? "Still connected. Turn on the API at Google." : names.join(", "),
    action: "Open Connections", press: () => { showStopped.set(true); visit(settingsHref("connections")); },
  };
  if (accounts.length === 1 && first!.mac?.reading_stopped) return { ...base, picture: "connection-stopped", title: `${first!.service_name} stopped`,
    line: "Your agents cannot read messages", action: NO_ACCESS.action, press: () => signInAgain(first!) };
  if (accounts.length === 1) return { ...base, picture: "connection-stopped", title: `${first!.service_name} stopped`, line: "Your agents cannot use it",
    action: "Sign in again", press: () => signInAgain(first!) };
  return { ...base, picture: "connections-stopped", title: names.length === 1 ? `${accounts.length} ${names[0]} accounts stopped` : `${names.length} services stopped`,
    line: names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`,
    action: "See them", press: () => { showStopped.set(true); visit(settingsHref("connections")); } };
}
