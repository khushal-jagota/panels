import type { MessagePiece, SentMessagePiece } from "../wire";
import type { PendingAttachment } from "../attachmentUploads/contracts";
import { uploadPiece } from "../attachmentUploads/pieces";
import type { SentMessage } from "./fate";

type StoredFile = Exclude<MessagePiece, { piece: "text" }>;
/** A file stays in its original slot as the transfer completes and the server names its copy. */
export type MessagePart = (MessagePiece | SentMessagePiece) & {
  transfer?: PendingAttachment;
  stored?: StoredFile;
};

/** Admit current composer handles and the split records saved by earlier builds. */
export function completeMessage(message: SentMessage): SentMessage {
  const { uploads, ...rest } = message;
  if (!uploads?.length) return message;
  const content: MessagePart[] = message.content.filter(part => part.piece !== "video_upload" && part.piece !== "attachment_upload");
  for (const transfer of uploads) {
    content.push({ piece: "attachment_upload", upload_id: transfer.uploadId ?? "", transfer });
  }
  return { ...rest, content };
}

export function messageUploads(message: SentMessage): PendingAttachment[] {
  return message.uploads ?? message.content.flatMap(part => part.transfer ? [part.transfer] : []);
}

export function requestContent(message: SentMessage): SentMessagePiece[] {
  return message.content.map(part => {
    if (part.transfer) {
      if (part.transfer.phase !== "ready" || !part.transfer.uploadId) throw new Error("The file is not ready.");
      return uploadPiece(part.transfer);
    }
    const { stored: _stored, ...piece } = part;
    if ("stored_file_id" in piece) throw new Error("The message belongs to the server.");
    return piece;
  });
}

export function recordedContent(message: SentMessage): MessagePiece[] | null {
  const pieces: MessagePiece[] = [];
  for (const part of message.content) {
    if (part.piece === "text" || "stored_file_id" in part) pieces.push(part);
    else if (part.stored) pieces.push(part.stored);
    else return null;
  }
  return pieces;
}

export function mergeStoredFiles(message: SentMessage, record: readonly MessagePart[]): SentMessage {
  const files = record.filter((piece): piece is StoredFile => "stored_file_id" in piece);
  if (!files.length) return message;
  let index = 0;
  const content = message.content.map(part => {
    if (part.piece === "text") return part;
    const stored = files[index++];
    return stored ? { ...part, stored } : part;
  });
  // Some earlier records retained only the caption.
  return { ...message, content: [...content, ...files.slice(index)] };
}

export function partName(part: MessagePart): string {
  if (part.piece === "text") return part.text;
  return part.stored?.file_name ?? part.transfer?.fileName
    ?? ("file_name" in part ? part.file_name : null) ?? (part.piece === "image" ? "Image message" : "File message");
}
