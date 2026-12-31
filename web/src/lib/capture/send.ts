import type { CaptureAnswer, CaptureReceipt, CaptureRequest, CaptureSend, CaptureWorker } from "../../../../desktop/src/bridge";
import { attachmentUploadAdapter } from "../conversation/attachmentUploads/adapter";
import { attachmentTransfersFor } from "../conversation/attachmentUploads/uploads";
import { mintSentMessageId } from "../conversation/outgoing";
import { sentMessageLedgerFor } from "../conversation/sentMessages/ledger.svelte";
import { pictureFile } from "./picture";
import { pointingKnown } from "./offer";
import { point } from "./pointing.svelte";

/** The Mac app asks for the list, and later sends one picture. It can also press the keys for this window. */
export async function answerCapture(request: CaptureRequest, people: () => CaptureWorker[]): Promise<CaptureAnswer> {
  if (request.kind === "point") { void point(); return null; }
  if (request.kind === "workers") return people();
  return sendPicture(request.send, people());
}

export async function sendPicture({ worker, png, note }: CaptureSend, people: readonly CaptureWorker[]): Promise<CaptureReceipt> {
  const destination = people.find(p => p.id === worker.id && p.conversation === worker.conversation);
  if (!destination) return { status: "error", reason: "This conversation changed. Choose someone else, or start again." };

  const conversationId = destination.conversation;
  const owner = { kind: destination.kind ?? "ticket", id: destination.id };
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
  pointingKnown();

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
