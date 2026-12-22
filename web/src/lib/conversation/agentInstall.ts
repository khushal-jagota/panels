/** Puts an agent on a machine that has none, and waits for the outcome.
 *
 * The machine owns the install: it goes on when nobody watches. So an answer that never came
 * says nothing about it. Then this reads the machine's card, and never starts a second install.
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

/** Resolves once the agent is there. Rejects with a sentence that says what to do next. */
export async function installAgent(
  key: ConversationBackendKey, machineId: string, wait: (ms: number) => Promise<void>
): Promise<void> {
  let result = await installBackend(key, machineId).catch((problem: unknown) => {
    if (machineCanStillWork(problem)) return look(key, machineId);
    throw problem;
  });
  while (result.outcome === "queued") {
    await wait(LOOK_AGAIN_MS);
    const { update_id: id } = result;
    // 409: the machine finished that install and keeps no record of it.
    result = await (id === undefined ? look(key, machineId) : queuedBackendUpdate(key, machineId, id))
      .catch((problem: unknown) => {
        if (machineCanStillWork(problem) || (problem instanceof ConversationWireError && problem.status === 409))
          return look(key, machineId);
        throw problem;
      });
  }
  if (result.outcome === "failed" || result.outcome === "cancelled") throw new Error(result.detail);
}

/** The machine got the request and did not answer (504), or no answer reached this page. */
function machineCanStillWork(problem: unknown): boolean {
  return !(problem instanceof ConversationWireError) || problem.status === 504;
}

async function look(key: ConversationBackendKey, machineId: string): Promise<BackendUpdateResult> {
  const card = await readBackends(true, machineId)
    .then(cards => cards.find(item => item.backend_key === key), () => undefined);
  if (card?.installed) return { outcome: "succeeded", detail: "", output_tail: "" };
  if (card?.pending_update?.outcome === "queued") return card.pending_update;
  throw new Error("This machine did not say if the install finished. Close this, check for updates, then try again.");
}
