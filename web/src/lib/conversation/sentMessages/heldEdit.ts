import { saveDraft } from "../../outbox/drafts";
import { randomClientId } from "../../clientIdentity";
import { messageContentText } from "../wire";
import type { PendingAttachment, UploadDestination } from "../attachmentUploads/contracts";
import { attachmentUploadAdapter } from "../attachmentUploads/adapter";
import { copyStoredFile } from "../attachmentUploads/copies";
import type { AttachmentTransfers } from "../attachmentUploads/uploads";
import type { SentMessage } from "./fate";
import { recordedContent } from "./parts";

export type HeldEdit = {
  operationId: string;
  heldPromptId: string;
  messageId: string;
  conversationId: string;
  words: string;
  runSelection?: SentMessage["runSelection"];
  files: PendingAttachment[];
};

/** A linked upload belongs to the original message. Obtain fresh, ready uploads before
 *  withdrawal. The server copies each file it keeps. */
export async function secureEdit(key: string, message: SentMessage, destination: UploadDestination,
  transfers: AttachmentTransfers, nextId: () => number): Promise<HeldEdit> {
  const content = recordedContent(message);
  if (!content || !message.conversationId || message.fate.kind !== "held" || !message.fate.heldPromptId) {
    throw new Error("Wait for the complete queued message before you edit it.");
  }
  const edit: HeldEdit = {
    operationId: randomClientId(), heldPromptId: message.fate.heldPromptId,
    messageId: message.messageId, conversationId: message.conversationId,
    words: messageContentText(content), runSelection: message.runSelection, files: []
  };
  try {
    for (const piece of content) {
      if (piece.piece === "text") continue;
      edit.files.push(await copyStoredFile(edit.conversationId, piece, destination, nextId(), attachmentUploadAdapter));
    }
    await saveDraft(key, { edit });
    return edit;
  } catch (error) {
    for (const file of edit.files) transfers.remove(file);
    throw new Error("Edit could not save the draft. The message was not withdrawn. " +
      (error instanceof Error ? error.message : ""));
  }
}

/** A restart reuses the saved operation. Home returns its original withdrawal receipt. */
export async function withdrawEdit(edit: HeldEdit, discard: (id: string, operationId: string) =>
  Promise<boolean | void> | void): Promise<boolean | void> {
  const running = withdrawals.get(edit.operationId);
  if (running) return running;
  const result = Promise.resolve(discard(edit.heldPromptId, edit.operationId))
    .finally(() => withdrawals.delete(edit.operationId));
  withdrawals.set(edit.operationId, result);
  return result;
}
const withdrawals = new Map<string, Promise<boolean | void>>();
