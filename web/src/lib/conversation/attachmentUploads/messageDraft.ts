import { isMessageDraft, openDraft } from "../../outbox/drafts";
import { base64ToBytes } from "../../encoding";
import type { SentMessagePiece } from "../wire";
import { readDraftPieces, saveDraftPieces } from "../../outbox/draftPieces";
import { attachmentUploadAdapter } from "./adapter";
import type { PendingAttachment, UploadDestination } from "./contracts";
import { recallDraftUploads, rememberDraftUploads, savedUploadKeys } from "./localSends";
import { saveAttachmentFiles } from "../../outbox/files";
import { attachmentIsTransferring, attachmentTransfersFor, openAttachmentDraft, publishAttachmentDraft, restoredPendingUploads, returnTransferToDraft, withMissingUploads } from "./uploads";

/** Old saved messages can still have inline bytes. Edit gives them the same upload as a new file. */
export function editUploads(key: string, destination: UploadDestination, pieces: readonly SentMessagePiece[], files: PendingAttachment[] = []): PendingAttachment[] {
  const transfers = attachmentTransfersFor(key, attachmentUploadAdapter);
  const current = openAttachmentDraft(key);
  const uploads = restoredPendingUploads(pieces, destination, withMissingUploads(current, files));
  let id = Math.max(0, ...uploads.map(file => file.id));
  for (const piece of pieces) {
    if (piece.piece !== "image" && piece.piece !== "file") continue;
    const file = new File([base64ToBytes(piece.data)], piece.file_name || "image", { type: piece.media_type });
    uploads.push(transfers.create(file, ++id, destination));
  }
  return uploads;
}

export function resumeDraftUploads(key: string, uploads: PendingAttachment[]): void {
  const transfers = attachmentTransfersFor(key, attachmentUploadAdapter);
  for (const file of uploads) {
    if (file.phase === "local") continue;
    if (attachmentIsTransferring(file)) returnTransferToDraft(file);
    else if (file.file) {
      void transfers.start(file);
      void transfers.measure(file);
    } else if (file.phase === "validating") void transfers.validate(file);
  }
}

const migrations = new Map<string, Promise<SentMessagePiece[]>>();
export function importMessageFiles(key: string, destination: UploadDestination, reviewId: string): Promise<SentMessagePiece[]> {
  const source = JSON.stringify([key, reviewId]);
  const pending = migrations.get(source);
  if (pending) return pending;
  const read = migrate(key, destination, reviewId).finally(() => migrations.delete(source));
  migrations.set(source, read);
  return read;
}

async function migrate(key: string, destination: UploadDestination, reviewId: string): Promise<SentMessagePiece[]> {
  if (isMessageDraft(key)) await openDraft(key);
  const review = "review-draft:" + reviewId;
  // A Ticket switch used to save the answer over the message. Check missing tokens
  // with home before they can be sent. A linked or cancelled token leaves the draft.
  for (const old of [...savedUploadKeys(key + ":follow-up:"), review]) {
    const saved = recallDraftUploads(old);
    if (!saved.length) continue;
    for (const file of saved) if (file.uploadId && !file.file) file.phase = "validating";
    const combined = withMissingUploads(openAttachmentDraft(key), saved);
    if (publishAttachmentDraft(key, combined)) rememberDraftUploads(old, []);
  }
  const pieces = await readDraftPieces(review);
  if (!pieces.length) return pieces;
  const before = openAttachmentDraft(key);
  const added = editUploads(key, destination, pieces).filter(file => !before.includes(file));
  const bytes = added.filter(file => file.file);
  if (bytes.length) await saveAttachmentFiles(bytes);
  if (!publishAttachmentDraft(key, withMissingUploads(openAttachmentDraft(key), added))) throw new Error("The attachments could not be saved in this browser.");
  resumeDraftUploads(key, added);
  await saveDraftPieces(review, []);
  return pieces;
}
