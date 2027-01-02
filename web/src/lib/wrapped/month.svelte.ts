import { visit } from "../pageMove/visit";
import type { WrappedView } from "../../../../server/wrapped/contracts";
import { mutateJson } from "../mutate";
import { queryClient } from "../queryClient";
import { settingsHref } from "../settings/address";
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
/** Only the agent that the person saw by name gets their words. */
export async function wrapMonth(month: string, agent: string): Promise<void> {
  try {
    await mutateJson(`/api/wrapped/${month}`, { method: "POST", body: { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, agent } });
  } finally { await queryClient.invalidateQueries({ queryKey: ["wrapped"] }); }
}

export const signIn = () => { visit(settingsHref("backends")); };
/** Who writes it and what it uses, or what is missing. */
export function offerWords({ agent, missing }: Pick<WrappedView, "agent" | "missing">, tokens: number | null): string {
  if (agent && tokens !== null) return `${agent.label} uses about ${tokens.toLocaleString("en")} tokens`;
  if (missing?.problem) return missing.problem;
  if (missing?.looking) return "Looking for your agent…";
  if (missing?.silent.length) return `${missing.silent.join(" and ")} ${missing.silent.length > 1 ? "do" : "does"} not answer`;
  return missing?.agents.length ? `${missing.agents.join(" or ")} must be signed in` : "No agent here can write it";
}
export const STEPS = { counting: "Counting your month…", writing: "Writing it…" };
export function problemWords({ problem, agent }: NonNullable<WrappedView["failed"]>): string {
  switch (problem) {
    case "signed_out": return `${agent} is signed out.`;
    case "usage_limit": return `${agent} reached its limit.`;
    case "no_agent": return agent ? `${agent} cannot write it now.` : "No agent is signed in.";
    case "little": return "There is too little to tell.";
    case "stopped": return "A restart stopped it.";
    default: return "It did not work this time.";
  }
}

export function wrappedCard(view: WrappedView, waits: string | null, press: { wrap: (month: string, agent: string) => void; open: (month: string) => void }): SidebarCard | null {
  const card = { kind: "offer", rotationKey: "wrapped", size: "medium", picture: "wrap" } as const;
  const ready = view.months.find(({ month, type }) => type !== null && month === waits);
  if (ready) return {
    ...card, id: `wrapped-${ready.month}`, phase: "done", title: `Your ${ready.name}, wrapped`, press: () => press.open(ready.month),
    done: { title: `${ready.name} is wrapped`, picture: "wrapped", action: "Open" },
  };
  const { offer, running, failed, agent } = view;
  if (!offer || (running && running.month !== offer.month)) return null;
  const { month, name } = offer, next = { ...card, id: `wrapped-${month}` };
  if (running) return { ...next, title: `Your ${name}, wrapped`, phase: "running", running: STEPS[running.step] };
  const words = offerWords(view, offer.tokens);
  if (!agent && view.missing?.problem) return { ...next, title: `Your ${name}, wrapped`, line: words, action: "Choose model", press: () => visit(settingsHref("wrapped")) };
  if (!agent) return { ...next, title: `Your ${name}, wrapped`, line: words, ...(view.missing?.agents.length && !view.missing.looking && { action: view.missing.silent.length ? "Look at it" : "Sign in", press: signIn }) };
  const wrap = { press: () => press.wrap(month, agent.key) };
  if (failed?.month === month) {
    const problem = problemWords(failed);
    // The card must name the agent that gets the words, so it stands there unless the problem names it.
    return { ...next, ...wrap, action: "Try again", ...(failed.agent === agent.label ? { title: `${name} is not wrapped yet`, line: problem } : { title: problem.slice(0, -1), line: words }) };
  }
  return { ...next, ...wrap, title: `Your ${name}, wrapped`, line: words, action: "Wrap it" };
}

const ID = "wrapped";
export function offerWrapped(view: WrappedView | undefined): void {
  const card = view ? wrappedCard(view, asked.month, {
    // A failed request shows as the lost connection, or as the same card.
    wrap: (month, agent) => { keepAsked(month); void wrapMonth(month, agent).catch(() => undefined); },
    open: openWrapped,
  }) : null;
  sidebarRequests.update(({ [ID]: _, ...others }) => card ? { ...others, [ID]: card } : others);
}
