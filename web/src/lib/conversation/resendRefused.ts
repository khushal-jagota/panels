/** Sending again a message the conversation turned away.
 *
 * A refused message is in the record, words and attachments both: the server kept the
 * files it was sent before it refused the delivery. Sending it again is a new message
 * with the same content. The server copies each kept file into a new upload, so any file
 * that went once can go again, and no bytes pass through this browser.
 */
import type { MessagePiece, PromptDeliveryMode } from "./wire";
import type { AttachmentUploadAdapter, PendingAttachment, UploadDestination } from "./attachmentUploads/contracts";
import { attachmentUploadAdapter } from "./attachmentUploads/adapter";
import { copyStoredFile } from "./attachmentUploads/copies";

/** The kept files of a recorded message as ready uploads. When one cannot be copied, the
 *  copies already made are dropped and nothing is sent. */
export async function uploadsFromRecorded(
  conversationId: string,
  content: readonly MessagePiece[],
  destination: UploadDestination,
  adapter: AttachmentUploadAdapter = attachmentUploadAdapter
): Promise<PendingAttachment[]> {
  const uploads: PendingAttachment[] = [];
  try {
    for (const piece of content) {
      if (piece.piece !== "text") uploads.push(await copyStoredFile(conversationId, piece, destination, uploads.length + 1, adapter));
    }
    return uploads;
  } catch (error) {
    dropUploads(uploads, adapter);
    throw error;
  }
}

/** Every kept file that can still be copied. Edit brings these back, and
 *  `failure` says why the first of the others could not come. */
export async function editableUploadsFromRecorded(
  conversationId: string,
  content: readonly MessagePiece[],
  destination: UploadDestination,
  adapter: AttachmentUploadAdapter = attachmentUploadAdapter
): Promise<{ uploads: PendingAttachment[]; failure: unknown }> {
  const uploads: PendingAttachment[] = [];
  let failure: unknown = null;
  for (const piece of content) {
    if (piece.piece === "text") continue;
    try { uploads.push(await copyStoredFile(conversationId, piece, destination, uploads.length + 1, adapter)); }
    catch (error) { failure ??= error; }
  }
  return { uploads, failure };
}

export function dropUploads(uploads: readonly PendingAttachment[], adapter: AttachmentUploadAdapter = attachmentUploadAdapter): void {
  for (const upload of uploads) if (upload.uploadId) void adapter.cancel(upload.uploadId).catch(() => undefined);
}

/** Given by the live conversation to the messages in it. `available` says whether this
 *  pane can send at all (a past conversation is read only); `resend` sends a recorded
 *  message's content again, as a new message, and resolves true once it got away. */
export type ResendRecordedMessage = {
  available(): boolean;
  /** ``refusedSequence`` is the refused row's sequence: the new prompt names it, and the
   *  refused bubble folds away once that prompt is recorded. */
  edit?(conversationId: string, content: readonly MessagePiece[]): Promise<boolean>;
  editLocal?(id: string): Promise<boolean>;
  resend(conversationId: string, content: readonly MessagePiece[], mode: PromptDeliveryMode, refusedSequence?: number): Promise<boolean>;
};
export const RESEND_RECORDED_MESSAGE = Symbol("conversation-resend-recorded-message");
