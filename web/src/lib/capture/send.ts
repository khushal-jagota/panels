import type { CaptureAnswer, CaptureReceipt, CaptureRequest, CaptureWorker } from "../../../../desktop/src/bridge";
import { attachmentUploadAdapter } from "../conversation/attachmentUploads/adapter";
import { attachmentTransfersFor } from "../conversation/attachmentUploads/uploads";
import { mintSentMessageId } from "../conversation/outgoing";
import { sentMessageLedgerFor } from "../conversation/sentMessages/ledger.svelte";
import type { NavigationTicket } from "../navigation/presentation";
import { pictureFile } from "./picture";
import { requestPoint } from "./preview.svelte";

export function captureWorkers(tickets: Iterable<NavigationTicket>, current: string | null): CaptureWorker[] {
  return Array.from(tickets).sort((a,b) => (b.activity_at ?? 0) - (a.activity_at ?? 0))
    .flatMap(row => row.terminal || row.integrity_error || row.conversation_id === undefined ? [] : [{
      id: row.id, conversation: row.conversation_id, title: row.title, manager: row.manager_title ?? "The Boss", current: row.id === current,
    }]);
}

export async function answerCapture(request: CaptureRequest, tickets: Iterable<NavigationTicket>, current: string | null): Promise<CaptureAnswer> {
  if (request.kind === "point") { requestPoint(); return null; }
  const workers = captureWorkers(tickets, current);
  if (request.kind === "workers") return workers;
  const { worker, png, note } = request.send;
  const destination = workers.find(w => w.id === worker.id && w.conversation === worker.conversation);
  if (!destination) return { status: "error", reason: "This conversation changed. Choose another Worker or reopen capture." };

  const conversationId = destination.conversation;
  const owner = { kind: "ticket" as const, id: destination.id };
  const ledger = sentMessageLedgerFor(owner);
  const transfers = attachmentTransfersFor("capture", attachmentUploadAdapter);
  const sentAt = Date.now(), messageId = mintSentMessageId(sentAt);
  let file;
  try {
    file = transfers.create(pictureFile(png), 1, { ...owner, expected_conversation_id: conversationId });
  } catch { return { status: "error", reason: "Cannot attach this picture. Try Selection only." }; }

  // This send has its own draft identity. Never clear text, files or unread messages in
  // the conversation that was open when the shortcut was pressed.
  const reason = await ledger.add({
    messageId, restored: false, conversationId, uploads: [file],
    content: note ? [{ piece: "text", text: note }] : [],
    senderLabel: "owner", mode: "steer", sentAtUnixMilliseconds: sentAt, queueWhilePending: false,
    request: { conversation_id: conversationId, sender_label: "owner", mode: "steer",
      sender_message_id: messageId, sent_at_unix_milliseconds: sentAt, owner_read_through_sequence: 0 },
    fate: { kind: "waiting" },
  }, { draftKey: "capture:" + messageId });
  if (reason) { transfers.remove(file); return { status: "error", reason }; }

  return new Promise<CaptureReceipt>(resolve => {
    function finish(answer: CaptureReceipt) {
      stop();
      clearTimeout(timer);
      resolve(answer);
    }
    function check() {
      const fate = ledger.find(messageId)?.fate;
      if (fate?.kind === "accepted" || fate?.kind === "delivered" || fate?.kind === "held") finish({ status: "sent" });
      else if (!fate || fate.kind === "refused" || fate.kind === "uncertain" || fate.kind === "no_answer" ||
        (fate.kind === "waiting" && fate.paused)) finish({ status: "check" });
    }
    const timer = setTimeout(() => finish({ status: "queued" }), 4500);
    const stop = ledger.onFateMoved(message => { if (message.messageId === messageId) check(); });
    check();
  });
}
