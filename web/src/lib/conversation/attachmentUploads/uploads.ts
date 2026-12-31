import { inPlainWords } from "../../api";
import { randomClientId } from "../../clientIdentity";
import { addRestoredFile, rememberAttachmentFile, forgetAttachmentFile, checkpointAttachmentFiles, watchRestoredAttachments, takeRefusedAttachment } from "../../outbox/files";
import { byteSizeText } from "../../byteSize";
import { isSafeConversationFileName } from "../pendingFiles";
import { draftFiles } from "../../outbox/drafts";
import { recallDraftUploads, rememberDraftUploads, savedUploadKeys } from "./localSends";
import { MAX_ATTACHMENT_BYTES } from "../../../../../server/conversation/attachment_policy";
import { measureLocalMedia } from "../../mediaFrame";
import type { PendingAttachment, UploadDestination, AttachmentUploadAdapter } from "./contracts";

/** Every transfer this tab runs, by its attachment. They belong to the app, not to a page. */
const validating = new WeakSet<PendingAttachment>();
const running = new Map<PendingAttachment, AbortController>();
/** Who hears a sent attachment's progress. A send hands its files to the sent-message ledger. */
const handedOver = new WeakMap<PendingAttachment, () => void>();

/** A sent message's file now belongs to `changed`'s owner. Its transfer goes on, and the page
 *  that started it no longer stops it when it closes. */
export function handOverAttachment(attachment: PendingAttachment, changed: () => void): void {
  handedOver.set(attachment, changed);
}
/** A file whose message left the ledger, such as one taken back to Edit, belongs to whoever
 *  starts it next, or to the owner that started it. */
export function releaseAttachment(attachment: PendingAttachment): void {
  handedOver.delete(attachment);
}
export function attachmentIsTransferring(attachment: PendingAttachment): boolean {
  return running.has(attachment);
}

/** Starts and stops transfers. Completion updates the attachment; it never submits a draft. */
export class AttachmentTransfers {
  private restored: PendingAttachment[] = [];
  private unwatch = watchRestoredAttachments(() => this.restore(this.restored));
  constructor(private adapter: AttachmentUploadAdapter, private changed: (attachment: PendingAttachment) => void) {}
  restore(attachments: PendingAttachment[]): void {
    this.restored = attachments;
    for (const attachment of attachments) {
      const refusal = takeRefusedAttachment(attachment);
      if (refusal) void this.start(attachment, typeof refusal === 'string' ? refusal : undefined);
    }
  }
  create(file: File, id: number, destination: UploadDestination): PendingAttachment {
    if (!isSafeConversationFileName(file.name) || file.size < 0 || file.size > MAX_ATTACHMENT_BYTES)
      throw new Error(`Choose a file up to ${byteSizeText(MAX_ATTACHMENT_BYTES)}.`);
    const attachment: PendingAttachment = { id, fileKey: randomClientId(), fileName: file.name, byteCount: file.size, mediaType: file.type || "application/octet-stream", destination: {...destination}, phase: "uploading", receivedBytes: 0, file,
      ...(/^image\/(png|jpeg|gif|webp)$/.test(file.type) ? { previewUrl: URL.createObjectURL(file) }
        : /^video\//.test(file.type) || /\.(mp4|mov|webm)$/i.test(file.name) ? { localVideoUrl: URL.createObjectURL(file) } : {}) };
    rememberAttachmentFile(attachment);
    checkpointAttachmentFiles();
    return attachment;
  }
  /** Read the picture's or video's size from the local file, before its upload ends. Pass the
   *  attachment as the caller keeps it (its state proxy, if any), so the size is seen. */
  async measure(attachment: PendingAttachment): Promise<void> {
    const url = attachment.previewUrl ?? attachment.localVideoUrl;
    if (!url) return;
    const size = await measureLocalMedia(url, attachment.previewUrl ? "image" : "video");
    if (!size) return;
    attachment.width = size.width;
    attachment.height = size.height;
    this.changed(attachment);
  }
  async start(attachment: PendingAttachment, refusedReservation?: string): Promise<void> {
    if (!attachment.file) { attachment.phase = "interrupted"; attachment.error = "Select the file again, then press Send."; this.changed(attachment); return; }
    running.get(attachment)?.abort();
    const abort = new AbortController();
    running.set(attachment, abort);
    // Whoever starts a transfer hears it. A send hands it on again.
    handedOver.delete(attachment);
    const changed = () => (handedOver.get(attachment) ?? this.changed)(attachment);
    rememberAttachmentFile(attachment);
    const previousId = attachment.uploadId;
    attachment.uploadId = refusedReservation;
    attachment.phase = "uploading"; attachment.error = undefined; attachment.receivedBytes = 0; changed();
    if (previousId && !refusedReservation) void this.adapter.cancel(previousId).catch(() => undefined);
    try {
      const reservation = refusedReservation ? {upload_id: refusedReservation} : await this.adapter.reserve(attachment.destination, attachment.file, abort.signal);
      if (abort.signal.aborted) { void this.adapter.cancel(reservation.upload_id).catch(() => undefined); return; }
      attachment.uploadId = reservation.upload_id;
      changed();
      const ready = await this.adapter.transfer(reservation.upload_id, attachment.file, abort.signal, bytes => {
        if (abort.signal.aborted) return;
        attachment.receivedBytes = bytes;
        attachment.phase = bytes >= attachment.byteCount ? "validating" : "uploading";
        changed();
      });
      if (abort.signal.aborted) return;
      if (ready.state !== "ready") throw new Error(ready.error || "The file is not ready. Retry the upload.");
      attachment.phase = "ready"; attachment.receivedBytes = ready.byte_count;
      attachment.mediaType = ready.media_type || attachment.mediaType;
      attachment.notice = ready.notice ?? undefined;
      attachment.file = undefined;
    } catch (cause) {
      if (abort.signal.aborted) return;
      const error = inPlainWords(cause);
      attachment.phase = "failed";
      attachment.error = error instanceof Error ? error.message : "File upload failed.";
    } finally {
      if (running.get(attachment) === abort) running.delete(attachment);
      checkpointAttachmentFiles();
      changed();
    }
  }
  async validate(attachment: PendingAttachment): Promise<void> {
    // A live PUT owns its validating phase. A GET during that phase can still report
    // transferring and must not overwrite the PUT's eventual ready result.
    if (running.has(attachment) || validating.has(attachment)) return;
    const changed = () => (handedOver.get(attachment) ?? this.changed)(attachment);
    if (!attachment.uploadId) { attachment.phase = "interrupted"; changed(); return; }
    validating.add(attachment);
    try {
      const status = await this.adapter.status(attachment.uploadId);
      if (status.state === "linked" || status.state === "admitted") {
        removeDraftUploads([attachment]);
      }
      if (status.state !== "ready" || status.destination.expected_conversation_id !== attachment.destination.expected_conversation_id
        || status.destination.kind !== attachment.destination.kind || status.destination.id !== attachment.destination.id)
        throw new Error(status.error || "This file is no longer ready. Select it again.");
      attachment.fileName = status.filename;
      attachment.byteCount = status.byte_count;
      attachment.receivedBytes = status.received_bytes;
      attachment.mediaType = status.media_type || attachment.mediaType;
      attachment.notice = status.notice ?? undefined;
      attachment.phase = "ready";
      attachment.error = undefined;
    } catch (cause) {
      const error = inPlainWords(cause);
      attachment.phase = "failed"; attachment.error = error instanceof Error ? error.message : "Select the file again.";
    } finally { validating.delete(attachment); }
    changed();
  }
  remove(attachment: PendingAttachment): void {
    forgetAttachmentFile(attachment);
    running.get(attachment)?.abort(); running.delete(attachment);
    if (attachment.uploadId) void this.adapter.cancel(attachment.uploadId).catch(() => undefined);
    releaseLocalPreview(attachment);
  }
  dispose(): void { this.unwatch(); }
}

export { pendingUploadsAsPieces, restoredPendingUploads } from "./pieces";

/** A composer can move under an artifact without creating a second transfer owner. */
export const liveAttachmentDrafts = draftFiles;
// This runs before any AttachmentTransfers hears of the restore, because a refused upload starts from its file.
const stopWatching = watchRestoredAttachments(() => {
  stopWatching();
  for (const [key, uploads] of liveAttachmentDrafts)
    if (uploads.filter(addRestoredFile).length) liveAttachmentDrafts.set(key, [...uploads]);
});
export function publishAttachmentDraft(key: string, uploads: PendingAttachment[]): boolean {
  liveAttachmentDrafts.set(key, uploads);
  for (const attachment of uploads) rememberAttachmentFile(attachment);
  return rememberDraftUploads(key, uploads);
}
export function openAttachmentDraft(key: string, initial: PendingAttachment[] = []): PendingAttachment[] {
  const existing = liveAttachmentDrafts.get(key);
  if (existing) return existing;
  const restored = initial.length ? initial : recallDraftUploads(key);
  if (restored.length) publishAttachmentDraft(key, restored);
  return restored;
}
/** Let go of the browser's local copy of a picture or video. A message that was sent keeps
 *  its own reference (localSentMedia), so this runs only for an attachment taken away. */
export function releaseLocalPreview(attachment: PendingAttachment): void {
  if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
  if (attachment.localVideoUrl) URL.revokeObjectURL(attachment.localVideoUrl);
  attachment.previewUrl = undefined;
  attachment.localVideoUrl = undefined;
}
export function clearAttachmentDraft(key: string): void {
  for (const attachment of liveAttachmentDrafts.get(key) ?? []) releaseLocalPreview(attachment);
  publishAttachmentDraft(key, []);
}
// A question can offer the same running upload as the message draft.
function refreshDrafts(attachment: PendingAttachment): void {
  for (const [name, files] of liveAttachmentDrafts)
    if (files.includes(attachment)) publishAttachmentDraft(name, [...files]);
}

export function returnTransferToDraft(attachment: PendingAttachment): void {
  handOverAttachment(attachment, () => refreshDrafts(attachment));
}

const draftTransfers = new Map<string, AttachmentTransfers>();
export function attachmentTransfersFor(key: string, adapter: AttachmentUploadAdapter): AttachmentTransfers {
  let transfers = draftTransfers.get(key);
  if (!transfers) {
    transfers = new AttachmentTransfers(adapter, refreshDrafts);
    draftTransfers.set(key, transfers);
  }
  transfers.restore(liveAttachmentDrafts.get(key) ?? []);
  return transfers;
}

type UploadIdentity = Pick<PendingAttachment, "fileKey" | "uploadId">;
export function sameUpload(a: UploadIdentity, b: UploadIdentity): boolean {
  return a === b || Boolean(a.uploadId && a.uploadId === b.uploadId || a.fileKey && a.fileKey === b.fileKey);
}

/** The files and those of `more` that they lack, each once and with its own local number. */
export function withMissingUploads(files: PendingAttachment[], more: readonly PendingAttachment[]): PendingAttachment[] {
  const all = [...files];
  for (const file of more) {
    if (all.some((each) => sameUpload(each, file))) continue;
    // A transfer in progress updates this object by identity.
    if (all.some(each => each.id === file.id)) file.id = Math.max(...all.map(each => each.id), ...more.map(each => each.id)) + 1;
    all.push(file);
  }
  return all.length === files.length ? files : all;
}

// A duplicated window starts with its own copy of session storage. Only withdraw
// matching files there. A snapshot from another window must never replace a draft.
function withdraw(files: UploadIdentity[]): void {
  const keep = (file: PendingAttachment) => !files.some(sent => sameUpload(sent, file));
  for (const [key, draft] of liveAttachmentDrafts) {
    const left = draft.filter(keep);
    if (left.length !== draft.length) publishAttachmentDraft(key, left);
  }
  for (const key of savedUploadKeys("")) {
    if (liveAttachmentDrafts.has(key)) continue;
    const draft = recallDraftUploads(key);
    const left = draft.filter(keep);
    if (left.length !== draft.length) rememberDraftUploads(key, left);
  }
}
const withdrawals = typeof window !== "undefined" && window.BroadcastChannel
  ? new window.BroadcastChannel("panels-draft-withdrawals") : null;
if (withdrawals) withdrawals.onmessage = event => withdraw(event.data);
export function removeDraftUploads(files: UploadIdentity[]): void {
  if (!files.length) return;
  withdraw(files);
  withdrawals?.postMessage(files.map(({ fileKey, uploadId }) => ({ fileKey, uploadId })));
}
