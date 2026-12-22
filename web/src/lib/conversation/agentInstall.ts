/** Puts an agent on a machine that has none, and waits for the outcome.
 *
 * The machine owns the install: it goes on when nobody watches, and while this page has no
 * connection. So an answer that never came says nothing about it. Then this asks the machine
 * until it answers, and never starts a second install.
 */

import {
  ConversationWireError,
  installBackend,
  queuedBackendUpdate,
  readBackends,
  type BackendUpdateResult,
  type ConversationBackendKey
} from "./wire";

const LOOK_AGAIN_MS = 3000;
/** How often in a row the machine can leave a question open: ten minutes, as long as an install
 *  can run. A page that sleeps, such as on a locked phone, does not count down. */
const UNANSWERED_LIMIT = 200;
/** A machine that knows of no install can still be about to start it. Ask it once more. */
const IDLE_LIMIT = 2;

/** What asking the machine said: an outcome, or nothing yet. */
type Asked = BackendUpdateResult | "no answer" | "no install";

/**
 * Resolves once the agent is there, or once `left` says that nobody waits any more. Rejects with
 * a sentence that says what to do next.
 */
export async function installAgent(
  key: ConversationBackendKey, machineId: string, wait: (ms: number) => Promise<void>, left: () => boolean
): Promise<void> {
  let asked: Asked = await installBackend(key, machineId).catch((problem: unknown) => {
    if (machineCanStillWork(problem)) return "no answer" as const;
    throw problem;
  });
  let updateId: string | undefined;
  let unanswered = 0;
  let idle = 0;
  while (typeof asked === "string" || asked.outcome === "queued") {
    if (typeof asked !== "string") updateId = asked.update_id;
    unanswered = asked === "no answer" ? unanswered + 1 : 0;
    idle = asked === "no install" ? idle + 1 : 0;
    if (idle === IDLE_LIMIT) throw new Error("The install did not start. Try again.");
    if (unanswered === UNANSWERED_LIMIT)
      throw new Error("This machine has not answered for ten minutes. The install can still finish. Look here again later.");
    // The first question goes out at once, so an answer that was only lost costs no time.
    if (unanswered !== 1 || updateId !== undefined) await wait(LOOK_AGAIN_MS);
    if (left()) return;
    asked = updateId === undefined ? await look(key, machineId) : await follow(key, machineId, updateId);
  }
  if (asked.outcome === "failed" || asked.outcome === "cancelled") throw new Error(asked.detail);
}

/** No answer reached this page (0), a home that restarts (502), or a silent machine (504). A 503
 *  is the home's word that the machine never got the request. */
function machineCanStillWork(problem: unknown): boolean {
  return !(problem instanceof ConversationWireError) || [0, 502, 504].includes(problem.status);
}

async function follow(key: ConversationBackendKey, machineId: string, updateId: string): Promise<Asked> {
  try {
    return await queuedBackendUpdate(key, machineId, updateId);
  } catch (problem) {
    // 409: the machine has no such install any more, such as after its own restart.
    return problem instanceof ConversationWireError && problem.status === 409 ? look(key, machineId) : "no answer";
  }
}

async function look(key: ConversationBackendKey, machineId: string): Promise<Asked> {
  const cards = await readBackends(true, machineId).catch(() => null);
  const card = cards?.find(item => item.backend_key === key);
  // An old card of a machine that is away says nothing about now.
  if (card === undefined || card.refresh_failure) return "no answer";
  if (card.installed) return { outcome: "succeeded", detail: "", output_tail: "" };
  if (card.pending_update?.outcome === "queued") return card.pending_update;
  if (card.install_failure) return { outcome: "failed", detail: card.install_failure, output_tail: "" };
  return "no install";
}
