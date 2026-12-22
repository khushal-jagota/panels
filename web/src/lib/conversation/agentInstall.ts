/** Puts an agent on a machine that has none, and waits for the outcome.
 *
 * The machine owns the install: it goes on when nobody watches, and while this page has no
 * connection. So this page gives the install a number and only repeats one question: how does
 * this install go? The first question that arrives starts it. Asked again, the machine answers
 * for the same install and starts no second one.
 */

import { ConversationWireError, installBackend, type BackendUpdateResult, type ConversationBackendKey } from "./wire";
import { QUEUED_BACKEND_UPDATE_LIMIT_MS } from "../requestLimit/config";

const ASK_AGAIN_MS = 3000;
/** How long the machine can leave the question open. An install itself ends after ten minutes. */
const NO_ANSWER_LIMIT_MS = 10 * 60 * 1000;
/** The longest that one question and its pause take. A page that slept took longer, and the time
 *  it slept says nothing about the machine. */
const LONGEST_TURN_MS = QUEUED_BACKEND_UPDATE_LIMIT_MS + ASK_AGAIN_MS;

/**
 * Resolves once the agent is there, or once `left` says that nobody waits any more. Rejects with
 * a sentence that says what to do next.
 */
export async function installAgent(
  key: ConversationBackendKey, machineId: string, installId: string,
  wait: (ms: number) => Promise<void>, left: () => boolean
): Promise<void> {
  let first = true;
  let unanswered = 0;
  while (!left()) {
    const asked = performance.now();
    let answer: BackendUpdateResult | null = null;
    try {
      answer = await installBackend(key, machineId, installId);
    } catch (problem) {
      if (refuses(problem, first)) throw problem;
    }
    first = false;
    if (answer !== null && answer.outcome !== "queued") {
      if (answer.outcome === "failed" || answer.outcome === "cancelled") throw new Error(answer.detail);
      return;
    }
    if (left()) return;
    await wait(ASK_AGAIN_MS);
    unanswered = answer === null ? unanswered + Math.min(performance.now() - asked, LONGEST_TURN_MS) : 0;
    if (unanswered >= NO_ANSWER_LIMIT_MS)
      throw new Error("This machine has not answered for ten minutes. The install can still finish. Look here again later.");
  }
}

/** Only a definite no ends the wait. A 503 is one for the first question alone: the home then
 *  knows that the machine never got it. Later, it is a machine that is away for a moment. */
function refuses(problem: unknown, first: boolean): boolean {
  if (!(problem instanceof ConversationWireError)) return false;
  return (problem.status >= 400 && problem.status < 500) || (first && problem.status === 503);
}
