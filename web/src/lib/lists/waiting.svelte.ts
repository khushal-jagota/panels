import type { NotebookChange } from "../../../../server/shared/notebook.ts";
import type { ActAnswer, Stopped } from "../../../../server/things/contracts.ts";
import { reconcileResources } from "../changeStream";
import { withinScreenWait } from "../mutate";
import type { ListsHost, Send, WindowChange } from "./contracts";

/** A change that an answer of the home can miss. */
export interface Waiting {
  readonly act: string;
  readonly change: WindowChange;
  /** Why the home did not take it. */
  readonly stopped: Stopped | null;
}

/** What this window did, until the answers on the screen hold it. All open lists share it. */
let onTheWay = $state.raw<readonly Waiting[]>([]);
/** Pages and lists on their way into the bin. */
let binned = $state.raw<readonly string[]>([]);

const KINDS = ["list", "label", "field", "view", "page"];
/** Oldest first. */
export function waitingIn(host: ListsHost): readonly Waiting[] {
  const unsent = KINDS.flatMap((kind) => host.unsent({ kind })).map(({ act, change, state }): Waiting =>
    ({ act: act.id, change, stopped: state.is === "stopped" ? state.answer : null }));
  const known = new Set(unsent.map(({ act, change }) => `${act} ${change.number}`));
  return [...onTheWay.filter(({ act, change }) => !known.has(`${act} ${change.number}`)), ...unsent];
}
export const isOnItsWayToTheBin = (id: string): boolean => binned.includes(id);

/** Sends, and shows the changes until the answers on the screen hold them. */
export const sendFrom = (host: ListsHost): Send => async (act, changes) => {
  const mine = changes.map((change): Waiting => ({ act: act.id, change, stopped: null }));
  const forget = (gone: readonly Waiting[]) => { onTheWay = onTheWay.filter((one) => !gone.includes(one)); };
  onTheWay = [...onTheWay, ...mine];
  let answers: ActAnswer;
  try { answers = await host.send(act, changes); } catch (error) { forget(mine); throw error; }
  forget(mine.filter(({ change }) => answers.get(change.number)?.is !== "saved"));
  void withinScreenWait(reconcileResources()).then(() => forget(mine));
  return answers;
};

/** Only for a check of the form: a wrong change does not compile. */
export const change = (one: NotebookChange): NotebookChange => one;
/** One act of a person. Gives the reason if the home did not take it. */
export async function act(host: ListsHost, changes: readonly NotebookChange[]): Promise<string | null> {
  try {
    const answers = await sendFrom(host)({ id: crypto.randomUUID() }, changes.map((one, number) => ({ ...one, number })));
    for (const answer of answers.values()) if (answer.is !== "saved" && answer.is !== "waits_for_yes") return whyStopped(answer as Stopped);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
export async function toTheBin(host: ListsHost, kind: "page" | "list", ids: readonly string[]): Promise<string | null> {
  binned = [...binned, ...ids];
  try {
    await host.moveToBin(ids.map((id) => ({ kind, id })));
    await withinScreenWait(reconcileResources());
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    binned = binned.filter((id) => !ids.includes(id));
  }
}
export function whyStopped(stopped: Stopped): string {
  if (stopped.is === "choose") return stopped.question;
  return stopped.is === "changed_since" ? "Somebody changed this a moment ago. Look at it, and try again." : stopped.why;
}
