import type { PendingAttachment } from "./attachmentUploads/contracts";
import type { MediaSize } from "../mediaFrame";
import { mediaSizeOf } from "../mediaFrame";

export type LocalMediaPiece = {
  piece: "local_media";
  kind: "image" | "video";
  url: string;
  name: string;
  size: MediaSize | null;
  progress: number | null;
};

/** Enough recent sends to cover every message still on its way. */
const KEPT_MESSAGES = 32;
const sent = new Map<string, readonly PendingAttachment[]>();

export function rememberSentAttachments(messageId: string, attachments: readonly PendingAttachment[]): void {
  if (!attachments.length) return;
  sent.delete(messageId);
  sent.set(messageId, [...attachments]);
  while (sent.size > KEPT_MESSAGES) sent.delete(sent.keys().next().value!);
}

export function sentAttachmentsOf(messageId: string | null | undefined): readonly PendingAttachment[] {
  return messageId ? sent.get(messageId) ?? [] : [];
}

export function localMediaOf(attachment: PendingAttachment): LocalMediaPiece | null {
  const url = attachment.previewUrl ?? attachment.localVideoUrl;
  if (!url) return null;
  return {
    piece: "local_media",
    kind: attachment.previewUrl ? "image" : "video",
    url,
    name: attachment.fileName,
    size: mediaSizeOf(attachment),
    progress: attachment.phase === "uploading" && attachment.byteCount > 0
      ? Math.min(100, Math.floor(attachment.receivedBytes * 100 / attachment.byteCount)) : null
  };
}
