import type { OwnerSendBody } from "./conversation/wire";
import type { SendOwner } from "./conversation/ownerSend";
import { mintSentMessageId } from "./conversation/outgoing";
import { sentMessageLedgerFor } from "./conversation/sentMessages/ledger.svelte";
import type { ViewerTarget } from "./filePreview";
import { fetchJson } from "./api";
import type { ManagerWorkspace, TicketDetail } from "./types";
import { readChiefPointer } from "./review/chiefMessage";

/** The agent that owns a file. A file of a message names none. */
export function fileOwner(target: ViewerTarget): SendOwner | null {
  if (target.kind === "ticket-file") return { kind: "ticket", id: target.ticketId };
  if (target.kind === "manager-file") return { kind: "manager", id: target.managerId };
  return target.kind === "chief-file" ? { kind: "chief", id: "chief" } : null;
}

export async function conversationOf({ kind, id }: SendOwner): Promise<string | null> {
  if (kind === "chief") return readChiefPointer();
  if (kind === "ticket") return (await fetchJson<Pick<TicketDetail, "conversation_id">>(`/api/tickets/${encodeURIComponent(id)}/workspace`)).conversation_id;
  return (await fetchJson<Pick<ManagerWorkspace, "manager">>(`/api/managers/${encodeURIComponent(id)}/workspace`)).manager.conversation_id;
}

/** Send the answers of a page as a message of the User. Hands back why they could not go, or null. */
export async function sendAnswers(owner: SendOwner, text: string, from?: { conversationId: string; page: OwnerSendBody["answers_page"] }): Promise<string | null> {
  let conversationId: string | null;
  try { conversationId = from?.conversationId ?? await conversationOf(owner); } catch { return "Regular Staff can’t be reached. Your answers are still here."; }
  const sentAt = Date.now();
  const messageId = mintSentMessageId(sentAt);
  return sentMessageLedgerFor(owner).add({
    messageId, restored: false, conversationId, content: [{ piece: "text", text }], senderLabel: "owner", mode: "steer",
    sentAtUnixMilliseconds: sentAt, queueWhilePending: false,
    request: { conversation_id: conversationId, sender_label: "owner", mode: "steer", sender_message_id: messageId, sent_at_unix_milliseconds: sentAt, ...(from && { answers_page: from.page }) },
    fate: { kind: "waiting" },
  });
}
