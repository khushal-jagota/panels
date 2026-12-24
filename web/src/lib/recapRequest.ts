import { SvelteMap } from "svelte/reactivity";
import { fateSentence } from "./conversation/composer";
import { theServerRefusedTheSend } from "./conversation/outgoing";
import type { PromptDeliveryFate } from "./conversation/wire";
import { recapRequestComplete } from "./hoverRecap";
import { mutateJson } from "./mutate";
import { RECAP_AWAIT_LIMIT_MS } from "./pageHeader/config";

export type RecapTarget = { kind: "ticket" | "manager" | "chief"; id: string };
/** When the shown recap was written, in Unix seconds. Undefined on a screen that does not know. */
type RecapWrittenAt = number | null | undefined;

/** Requests that got no answer, for every button that asks the same agent. The request possibly
 *  arrived, so no button sends another until a new recap shows or the wait for one ends. */
const unanswered = new SvelteMap<string, { note: string; writtenAt: RecapWrittenAt }>();
const CHECK_FIRST = "Check the result before another attempt.";
const keyOf = (target: RecapTarget) => `${target.kind}:${target.id}`;

/** What to say while an unanswered request blocks another press, or null when nothing blocks it. */
export function unansweredRecapNote(target: RecapTarget, writtenAt: RecapWrittenAt): string | null {
  const request = unanswered.get(keyOf(target));
  if (!request) return null;
  const arrived = writtenAt !== undefined && request.writtenAt !== undefined
    && recapRequestComplete(writtenAt, request.writtenAt);
  return arrived ? null : request.note;
}

function holdUnanswered(target: RecapTarget, writtenAt: RecapWrittenAt, note: string): void {
  const request = { note, writtenAt };
  unanswered.set(keyOf(target), request);
  setTimeout(() => { if (unanswered.get(keyOf(target)) === request) unanswered.delete(keyOf(target)); }, RECAP_AWAIT_LIMIT_MS);
}

/** Ask an agent for a fresh recap. `note` says why the request was not sent, when the server
 *  said so. A request with no answer has no note here: `unansweredRecapNote` gives its words. */
export async function requestRecap(target: RecapTarget, writtenAt: RecapWrittenAt): Promise<{ sent: boolean; note: string | null }> {
  // This request replaces an older one, so the older note cannot return beside it.
  unanswered.delete(keyOf(target));
  try {
    const fate = await mutateJson<PromptDeliveryFate>("/api/recap-requests", { method: "POST", body: { target } });
    if (fate.fate === "uncertain") {
      holdUnanswered(target, writtenAt, fateSentence(fate) ?? "delivery uncertain");
      return { sent: false, note: null };
    }
    const refused = fate.fate === "refused" || fate.fate === "suppressed";
    return { sent: !refused, note: refused ? fateSentence(fate) : null };
  } catch (problem) {
    const said = problem instanceof Error ? problem.message : "The update request wasn’t delivered.";
    if (theServerRefusedTheSend(problem)) return { sent: false, note: said };
    // The words for a write with no answer in time already end with the advice.
    holdUnanswered(target, writtenAt, said.endsWith(CHECK_FIRST) ? said : `${said.replace(/\.$/, "")}. ${CHECK_FIRST}`);
    return { sent: false, note: null };
  }
}
