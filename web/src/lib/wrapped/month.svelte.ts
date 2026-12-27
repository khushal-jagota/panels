import type { WrappedView } from "../../../../server/wrapped/contracts";
import { mutateJson } from "../mutate";
import { queryClient } from "../queryClient";
import { sidebarRequests, type SidebarCard } from "../sidebarCards";

/** The month on the whole screen. */
export const openMonth = $state<{ month: string | null }>({ month: null });
/** The month that was asked for on the card of this device. Its card stays until somebody opens it. */
const WAITS_KEY = "panels:wrapped-waits";
const asked = $state<{ month: string | null }>({ month: readAsked() });
function readAsked(): string | null { try { return localStorage.getItem(WAITS_KEY); } catch { return null; } }
function keepAsked(month: string | null): void {
  asked.month = month;
  try { if (month) localStorage.setItem(WAITS_KEY, month); else localStorage.removeItem(WAITS_KEY); } catch { /* Then the card leaves with the page. */ }
}

export function openWrapped(month: string): void {
  if (asked.month === month) keepAsked(null);
  openMonth.month = month;
}
export async function wrapMonth(month: string): Promise<void> {
  try {
    await mutateJson(`/api/wrapped/${month}`, { method: "POST", body: { zone: Intl.DateTimeFormat().resolvedOptions().timeZone } });
  } finally { await queryClient.invalidateQueries({ queryKey: ["wrapped"] }); }
}

export const about = (tokens: number) => `about ${tokens.toLocaleString("en")} tokens`;
export const STEPS = { counting: "Counting your month…", writing: "Writing it…" };
export function problemWords({ problem, agent }: NonNullable<WrappedView["failed"]>): string {
  switch (problem) {
    case "signed_out": return `${agent} is signed out.`;
    case "usage_limit": return `${agent} reached its limit.`;
    case "no_agent": return "No agent is signed in.";
    case "little": return "There is too little to tell.";
    default: return "The page was not good enough to show.";
  }
}

export function wrappedCard(view: WrappedView, waits: string | null, press: { wrap: (month: string) => void; open: (month: string) => void }): SidebarCard | null {
  const card = { kind: "offer", size: "medium", picture: "wrap" } as const;
  const ready = view.months.find(({ month, type }) => type !== null && month === waits);
  if (ready) return {
    ...card, id: `wrapped-${ready.month}`, phase: "done", title: `Your ${ready.name}, wrapped`, press: () => press.open(ready.month),
    done: { title: `${ready.name} is wrapped`, picture: "wrapped", action: "Open" },
  };
  const { offer, running, failed } = view;
  if (!offer || (running && running.month !== offer.month)) return null;
  const { month, name } = offer, next = { ...card, id: `wrapped-${month}`, press: () => press.wrap(month) };
  if (running) return { ...next, title: `Your ${name}, wrapped`, phase: "running", running: STEPS[running.step] };
  if (failed?.month === month) return { ...next, title: `${name} is not wrapped yet`, line: problemWords(failed), action: "Try again" };
  return { ...next, title: `Your ${name}, wrapped`, line: `A minute and ${about(offer.tokens!)}`, action: "Wrap it" };
}

const ID = "wrapped";
export function offerWrapped(view: WrappedView | undefined): void {
  const card = view ? wrappedCard(view, asked.month, {
    // A failed request shows as the lost connection, or as the same card.
    wrap: (month) => { keepAsked(month); void wrapMonth(month).catch(() => undefined); },
    open: openWrapped,
  }) : null;
  sidebarRequests.update(({ [ID]: _, ...others }) => card ? { ...others, [ID]: card } : others);
}
