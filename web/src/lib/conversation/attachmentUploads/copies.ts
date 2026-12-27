import { randomClientId } from "../../clientIdentity";
import { conversationFileHref, type MessagePiece } from "../wire";
import type { AttachmentUploadAdapter, PendingAttachment, UploadDestination } from "./contracts";

/** A new ready upload of a file that a conversation keeps. The server copies the bytes. */
export async function copyStoredFile(
  conversationId: string,
  piece: Exclude<MessagePiece, { piece: "text" }>,
  destination: UploadDestination,
  id: number,
  adapter: AttachmentUploadAdapter
): Promise<PendingAttachment> {
  const copy = await adapter.copy(destination, {
    conversationId, storedFileId: piece.stored_file_id, fileName: piece.file_name || "image"
  });
  const href = conversationFileHref(conversationId, piece.stored_file_id);
  return {
    id, fileKey: randomClientId(), fileName: copy.filename, byteCount: copy.byte_count,
    mediaType: copy.media_type ?? piece.media_type, destination: { ...destination },
    uploadId: copy.upload_id, phase: "ready", receivedBytes: copy.received_bytes,
    notice: copy.notice ?? undefined,
    // The kept file stands in for a local copy until the new message has its own.
    ...(piece.media_type.startsWith("image/") ? { previewUrl: href }
      : piece.media_type.startsWith("video/") ? { localVideoUrl: href } : {}),
    width: piece.width, height: piece.height
  };
}
