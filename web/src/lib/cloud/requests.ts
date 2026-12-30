import type { KeptCloudWork } from "../../../../server/shared/cloud";
import { fetchJson, PlannerFetchError } from "../api";
import { ownerSendPath, postOwnerSend } from "../conversation/ownerSend";
import { mutateJson } from "../mutate";
import { endsOnly } from "../sendAnswers";
import type { CloudOwnerKind } from "./words";

const act = (machineId: string, action: string, body?: KeptCloudWork) =>
  mutateJson(`/api/cloud-computers/${encodeURIComponent(machineId)}/${action}`, { method: "POST", ...(body ? { body } : {}) });

export const tryAgain = (machineId: string) => act(machineId, "try-again");
export const startNew = (machineId: string) => act(machineId, "start-new");
/** The home refuses it when the work is no longer what the person saw. */
export const deleteWithWork = (machineId: string, { kept, count }: KeptCloudWork) => act(machineId, "delete-with-work", { kept, count });
/** What that refusal found on the computer now. */
export const changedWork = (error: unknown): KeptCloudWork | null =>
  error instanceof PlannerFetchError && error.code === "revision_conflict" ? error.detail as KeptCloudWork : null;

/** The computer also stays for files that no push can save. */
const SAVE_WORK = "Your cloud computer holds work that is only there. Push everything that is not pushed. Move each file that somebody needs into `artifacts/`. Delete your own files that nobody needs, also beside the checkout. If you are not sure about a file, keep it and ask me.";
/** An ordinary message of the person, so it also wakes the computer. */
export const askToPush = (owner: { kind: CloudOwnerKind; id: string }, conversationId: string | null) =>
  postOwnerSend(ownerSendPath(owner), {
    conversation_id: conversationId, sender_label: "owner", mode: "queue", ...endsOnly(),
    content: [{ piece: "text", text: SAVE_WORK }],
  });

const signIn = (agent: string, action: string, body: object) =>
  ({ path: `/api/agent-sign-ins/${encodeURIComponent(agent)}/${action}`, options: { method: "POST", body } }) as const;
/** Gives the address of the sign-in page. */
export async function startAgentSignIn(agent: string): Promise<string> {
  const { path, options } = signIn(agent, "start", {});
  return (await fetchJson<{ address: string }>(path, options)).address;
}
export function finishAgentSignIn(agent: string, returnAddress: string): Promise<unknown> {
  const { path, options } = signIn(agent, "finish", { return_address: returnAddress });
  return mutateJson(path, options);
}
export function saveAgentKey(agent: string, key: string): Promise<unknown> {
  const { path, options } = signIn(agent, "key", { key });
  return mutateJson(path, options);
}
export const endAgentSignIn = (agent: string): Promise<unknown> =>
  mutateJson(`/api/agent-sign-ins/${encodeURIComponent(agent)}`, { method: "DELETE" });
