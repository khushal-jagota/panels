import { fetchJson } from "../api";
import { mutateJson } from "../mutate";
import { SEND_REQUEST_LIMIT_MS } from "../requestLimit/config";
import type { DeliveredMessage, OwnerSendBody, OwnerSendOutcome } from "./wire";

export type SendOwner = { kind: "chief" | "manager" | "ticket"; id: string };

export function ownerSendPath(owner: SendOwner): string {
  const category = owner.kind === "ticket" ? "tickets" : "managers";
  return `/api/${category}/${encodeURIComponent(owner.id)}/conversation/send`;
}

export function postOwnerSend(path: string, body: OwnerSendBody): Promise<DeliveredMessage> {
  return mutateJson<DeliveredMessage>(path, {
    method: "POST", keptInOutbox: true,
    body,
    transport: body.conversation_id !== null && body.sender_message_id && body.content.every(piece => piece.piece === "text")
      ? "identified-send" : "http",
    limitMs: SEND_REQUEST_LIMIT_MS
  });
}

export async function readOwnerSend(
  owner: SendOwner,
  messageId: string,
  signal?: AbortSignal
): Promise<OwnerSendOutcome | null> {
  const query = new URLSearchParams({ owner_kind: owner.kind, owner_id: owner.id });
  const { outcome } = await fetchJson<{ outcome: OwnerSendOutcome | null }>(
    `/api/conversation/owner-sends/${encodeURIComponent(messageId)}?${query}`,
    { cache: "no-store", signal }
  );
  return outcome;
}
