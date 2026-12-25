import type { CloudProblem } from "../../../../server/shared/cloud";
import { PlannerFetchError } from "../api";
import { ownerSendPath, postOwnerSend } from "../conversation/ownerSend";
import { mutateJson } from "../mutate";
import type { CloudOwnerKind } from "./words";

type KeptWork = Omit<Extract<CloudProblem, { kind: "work_not_pushed" }>, "kind">;
const act = (machineId: string, action: string, body?: KeptWork) =>
  mutateJson(`/api/cloud-computers/${encodeURIComponent(machineId)}/${action}`, { method: "POST", ...(body ? { body } : {}) });

export const tryAgain = (machineId: string) => act(machineId, "try-again");
export const startNew = (machineId: string) => act(machineId, "start-new");
/** The home refuses it when the work is no longer what the person saw. */
export const deleteWithWork = (machineId: string, { kept, count }: KeptWork) => act(machineId, "delete-with-work", { kept, count });
export const isChangedWork = (error: unknown): boolean => error instanceof PlannerFetchError && error.status === 409;

/** An ordinary message of the person, so it also wakes the computer. */
export const askToPush = (owner: { kind: CloudOwnerKind; id: string }, conversationId: string | null) =>
  postOwnerSend(ownerSendPath(owner), {
    conversation_id: conversationId, sender_label: "owner", mode: "queue",
    content: [{ piece: "text", text: "Push the work that is not pushed." }],
  });
