import { clientFetch, randomClientId } from "../../clientIdentity";
import { ATTACHMENT_READ_LIMIT_MS } from "../../requestLimit/config";
import { conversationFileHref, messageContentText } from "../wire";
import type { PendingAttachment, UploadDestination } from "../videoUploads/contracts";
import type { AttachmentTransfers } from "../videoUploads/uploads";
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
 *  withdrawal, through the same file access and upload checks as an ordinary attachment. */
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
      const name = piece.file_name ?? "image";
      const response = await clientFetch(conversationFileHref(edit.conversationId, piece.stored_file_id),
        { credentials: "same-origin" }, ATTACHMENT_READ_LIMIT_MS);
      if (!response.ok) throw new Error("Could not read " + name + ".");
      const blob = await response.blob();
      if (piece.piece === "file" && blob.size !== piece.byte_count) throw new Error("Incomplete file: " + name);
      const file = transfers.create(new File([blob], name, {type: piece.media_type}), nextId(), destination);
      edit.files.push(file);
      file.width = piece.width;
      file.height = piece.height;
      await transfers.start(file);
      if (file.phase !== "ready") throw new Error(file.error ?? "Could not copy " + name + ".");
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
