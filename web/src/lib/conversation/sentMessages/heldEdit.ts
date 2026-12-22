import { randomClientId } from "../../clientIdentity";
import { messageContentText } from "../wire";
import type { PendingAttachment, UploadDestination } from "../attachmentUploads/contracts";
import { attachmentUploadAdapter } from "../attachmentUploads/adapter";
import { copyStoredFile } from "../attachmentUploads/copies";
import type { AttachmentTransfers } from "../attachmentUploads/uploads";
import type { SentMessage } from "./fate";
import { recordedContent } from "./parts";

/** A withdrawal is recoverable even after its queue row and its HTTP answer both disappear. */
export type HeldEdit = {
  operationId: string;
  heldPromptId: string;
  messageId: string;
  conversationId: string;
  words: string;
  runSelection?: SentMessage["runSelection"];
  files: PendingAttachment[];
};

export function editKey(destination: string, conversationId: string): string {
  return "panels.held-edit:" + JSON.stringify([destination, conversationId]);
}

export function pendingEdit(key: string): HeldEdit | null {
  const saved = sessionStorage.getItem(key);
  return saved ? JSON.parse(saved) : null;
}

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
    sessionStorage.setItem(key, JSON.stringify(edit, (name, value) =>
      name === "previewUrl" || name === "localVideoUrl" ? undefined : value));
    return edit;
  } catch (error) {
    for (const file of edit.files) transfers.remove(file);
    throw new Error("Edit could not save the draft. The message was not withdrawn. " +
      (error instanceof Error ? error.message : ""));
  }
}
