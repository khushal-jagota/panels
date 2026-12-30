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

/** The read mark of a send that ends only this message, or none. Without a mark, home ends every message of the conversation. */
export const endsOnly = (sequence?: number): Pick<OwnerSendBody, "owner_read_through_sequence" | "owner_finished_sequences"> =>
  ({ owner_read_through_sequence: 0, ...(sequence !== undefined && { owner_finished_sequences: [sequence] }) });

export function retryAnswers(request?: Pick<OwnerSendBody, "answers_page" | "answers_pages"> | null) {
  if (request?.answers_page) return { answers_page: request.answers_page, ...endsOnly(request.answers_page.sequence) };
  if (request?.answers_pages) return { answers_pages: request.answers_pages, owner_read_through_sequence: 0,
    owner_finished_sequences: [...new Set(request.answers_pages.map(page => page.sequence))] };
  return undefined;
}

/** The message that answers belong to. */
export type AnsweredMessage = { conversationId: string; sequence: number };
/** Whether this browser sent answers that end the message. */
export const answeredFromHere = (owner: SendOwner, { conversationId, sequence }: AnsweredMessage): boolean =>
  sentMessageLedgerFor(owner).messages.some(({ request, fate }) =>
    request?.conversation_id === conversationId && request.owner_finished_sequences?.includes(sequence) && fate.kind !== "refused");

/** Send the answers of a page as a message of the User. Hands back why they could not go, or null. */
export async function sendAnswers(owner: SendOwner, text: string, from?: AnsweredMessage & { partial?: boolean; page?: OwnerSendBody["answers_page"] }): Promise<string | null> {
  let conversationId: string | null;
  try { conversationId = from?.conversationId ?? await conversationOf(owner); } catch { return "Regular Staff can’t be reached. Your answers are still here."; }
  const sentAt = Date.now();
  const messageId = mintSentMessageId(sentAt);
  return sentMessageLedgerFor(owner).add({
    messageId, restored: false, conversationId, content: [{ piece: "text", text }], senderLabel: "owner", mode: "steer",
    sentAtUnixMilliseconds: sentAt, queueWhilePending: false,
    request: { conversation_id: conversationId, sender_label: "owner", mode: "steer", sender_message_id: messageId, sent_at_unix_milliseconds: sentAt, ...endsOnly(from?.partial ? undefined : from?.sequence), ...(from?.page && { answers_page: from.page }) },
    fate: { kind: "waiting" },
  });
}
