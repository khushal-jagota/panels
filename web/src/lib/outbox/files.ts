import { items, list, messagesReady, nameOf, put, read } from "./storage";
import { deleteUnusedFiles, identity, unusedFiles } from "./fileReferences";
import type { PendingAttachment } from '../conversation/attachmentUploads/contracts';

export interface RefusedUploadWrite { id: string; input: string; method: string; body: BodyInit | null }
interface StoredAttachment { attachment: Omit<PendingAttachment, 'file'> & { file?: Blob | ArrayBuffer } }
/** The second address is in writes that a page saved before the uploads were renamed. */
export const UPLOAD_ROOTS = ['/api/conversation/attachment-uploads', '/api/conversation/video-uploads'];
const restored = new Map<string, PendingAttachment>();
const known = new Map<string, PendingAttachment>();
/** The files whose bytes are saved. A file that was replaced has to be saved again. */
const savedFiles = new Map<string, File>();
const safe = new Map<string, string | true>();
const owners = new Set<() => void>();
let pending = Promise.resolve();
let loaded = false;
export { identity } from "./fileReferences";
function snapshot(value: PendingAttachment): PendingAttachment {
  return { id: value.id, fileKey: value.fileKey, fileName: value.fileName, byteCount: value.byteCount, mediaType: value.mediaType,
    destination: { ...value.destination }, uploadId: value.uploadId, phase: value.phase,
    receivedBytes: value.receivedBytes, error: value.error, file: value.file, width: value.width, height: value.height };
}
/** Blob bytes stay in IndexedDB, never JSON or session storage. */
export function rememberAttachmentFile(value: PendingAttachment): void {
  if (typeof indexedDB === 'undefined' || typeof sessionStorage === 'undefined') return;
  known.set(identity(value), value);
}
export function forgetAttachmentFile(value: PendingAttachment): void {
  const id = identity(value);
  release(id);
  if (typeof indexedDB !== 'undefined' && typeof sessionStorage !== 'undefined') {
    pending = pending.then(async () => { await messagesReady(); await put(nameOf('file', id), undefined); }).catch(() => undefined);
  }
}
// The tab that got the receipt can differ from the one holding the original File.
const releases = typeof window !== "undefined" && window.BroadcastChannel
  ? new window.BroadcastChannel("panels-file-releases") : null;
if (releases) releases.onmessage = ({ data }) => {
  if (data.scope === nameOf("file")) data.keys.forEach(release);
};

function release(id: string): void {
  const file = restored.get(id);
  if (file?.previewUrl) URL.revokeObjectURL(file.previewUrl);
  if (file?.localVideoUrl) URL.revokeObjectURL(file.localVideoUrl);
  letGoOfSentFile(id);
}

/** The home has the bytes of a file that was sent, so this window lets go of them. The picture in the
 *  message keeps its address until the stored one takes its place (localSentMedia). */
export function letGoOfSentFile(id: string): void {
  known.delete(id); savedFiles.delete(id); restored.delete(id); safe.delete(id);
}

export function uploadFileKeys(uploads: ReadonlySet<string>): Record<string, string> {
  const keys: Record<string, string> = {};
  for (const [key, file] of known) {
    if (file.uploadId && uploads.has(file.uploadId)) keys[file.uploadId] = key;
  }
  return keys;
}

/** A decision can finish in a different window, after the draft has gone. */
export function releaseSubmittedFiles(keys: string[], after?: { drafts?: Promise<void>; decision?: string }): void {
  if (!keys.length || typeof indexedDB === "undefined") return;
  pending = pending.then(async () => {
    await messagesReady();
    await after?.drafts;
    const removed = await deleteUnusedFiles(keys, after?.decision);
    removed.forEach(release);
    if (removed.size) releases?.postMessage({ scope: nameOf("file"), keys: [...removed] });
  }).catch(() => undefined);
}

async function putFiles(entries: { id: string; attachment: StoredAttachment['attachment'] }[]): Promise<void> {
  await items('readwrite', store => {
    for (const { id, attachment } of entries) store.put({ attachment }, nameOf('file', id));
    return () => undefined;
  });
}

function restoredAttachment({ attachment }: StoredAttachment): PendingAttachment {
  const { file } = attachment;
  return Object.assign(attachment, {
    file: !file || file instanceof File ? file : new File([file], attachment.fileName, { type: attachment.mediaType })
  });
}

/** Write at attachment intake and when a transfer ends. Progress never recopies a large Blob.
 *  A failed write is tried again before a send and before an update. */
export function checkpointAttachmentFiles(): void {
  if (typeof indexedDB === 'undefined' || typeof sessionStorage === 'undefined') return;
  try { void saveAttachmentFiles([...known.values()].filter(file => file.file && savedFiles.get(identity(file)) !== file.file)).catch(() => undefined); }
  catch { /* The next save tries again. */ }
}

/** A send waits for its own file writes. An earlier failure on an unrelated draft
 *  cannot make a later successful save fail. */
export function saveAttachmentFiles(files: readonly PendingAttachment[]): Promise<void> {
  if (!files.length) return Promise.resolve();
  if (typeof indexedDB === 'undefined' || typeof sessionStorage === 'undefined') {
    throw new Error("The browser cannot keep the attachment until upload completes.");
  }

  const values = files.map(attachment => ({id: identity(attachment), attachment: snapshot(attachment)}));
  const result = pending.then(async () => {
    await messagesReady();
    const changed = values.filter(({id, attachment}) => !attachment.file || savedFiles.get(id) !== attachment.file);
    if (!changed.length) return;
    try { await putFiles(changed); }
    catch (error) {
      if ((error as Error | null)?.name === 'QuotaExceededError') throw error;
      // A private Safari window refuses a File here, but takes its bytes.
      for (const { id, attachment } of changed)
        await putFiles([{ id, attachment: { ...attachment, file: await attachment.file?.arrayBuffer() } }]);
    }
    for (const { id, attachment } of values) {
      if (attachment.file) savedFiles.set(id, attachment.file);
    }
  });
  pending = result.catch(() => undefined);
  return result;
}
/** Before navigation, keep bytes in the server's restart copy until a home can own them. */
export function pendingFiles(): PendingAttachment[] {
  return [...known.values()].filter(value => value.file).map(snapshot);
}
export async function importPendingFiles(files: PendingAttachment[]): Promise<void> {
  if (!files.length) return;
  await items('readwrite', store => {
    for (const attachment of files) store.put({ attachment }, nameOf('file', identity(attachment)));
    return () => undefined;
  });
}

/** Save every known file before the screens are replaced. It fails only when a file has bytes that
 *  neither the server nor the saved copy has, and they cannot be saved now. */
export async function flushFiles(): Promise<void> {
  if (typeof indexedDB === 'undefined' || typeof sessionStorage === 'undefined') return;
  const needsSave = (value: PendingAttachment) => value.file !== undefined && savedFiles.get(identity(value)) !== value.file;
  const files = [...known.values()];
  await saveAttachmentFiles(files.filter(needsSave));

  await pending;
}
export function hydrateAttachmentFile(value: PendingAttachment): PendingAttachment {
  const file = restored.get(identity(value));
  if (!file) return value;
  return Object.assign(file, value, { file: file.file, previewUrl: file.previewUrl, localVideoUrl: file.localVideoUrl });
}
/** Give an attachment that was opened before the saved files were read its file and picture. */
export function addRestoredFile(value: PendingAttachment): boolean {
  const saved = restored.get(identity(value));
  if (!saved || saved === value || value.file) return false;
  value.file = saved.file;
  value.previewUrl = saved.previewUrl;
  value.localVideoUrl = saved.localVideoUrl;
  known.set(identity(value), value);
  return true;
}
/** Another tab can attach a file after this tab opened. Read its bytes only on takeover. */
export async function recoverUpload(value: PendingAttachment): Promise<void> {
  if (value.file || value.phase === 'ready') return;
  const entry = await read<StoredAttachment>(nameOf('file', identity(value)));
  if (entry?.attachment.file) value.file = restoredAttachment(entry).file;
}

export function watchRestoredAttachments(callback: () => void): () => void {
  owners.add(callback);
  return () => owners.delete(callback);
}
export function takeRefusedAttachment(value: PendingAttachment): string | true | undefined {
  const key = identity(value);
  const result = safe.get(key);
  safe.delete(key);
  return result;
}
/** Restore bytes first. Only an explicit pre-handler refusal permits automatic transfer. */
export async function restoreFiles(refusals: readonly RefusedUploadWrite[]): Promise<void> {
  if (!loaded) {
    const entries = await list<StoredAttachment>(nameOf('file'));
    // Work from this snapshot only. A new upload can start before its draft is saved.
    const attachments = entries.map(restoredAttachment);
    if (attachments.length) void unusedFiles(attachments).then(releaseSubmittedFiles).catch(() => undefined);
    for (const value of attachments) {
      value.phase = value.phase === 'ready' ? 'validating' : 'interrupted';
      if (value.file) {
        if (/^image\/(png|jpeg|gif|webp)$/.test(value.mediaType)) value.previewUrl = URL.createObjectURL(value.file);
        else if (/^video\//.test(value.mediaType)) value.localVideoUrl = URL.createObjectURL(value.file);
      }
      restored.set(identity(value), value);
      known.set(identity(value), value);
      if (value.file) savedFiles.set(identity(value), value.file);
    }
    loaded = true;
  }
  for (const refusal of refusals) {
    for (const [key, value] of restored) {
      if (!value.file) continue;
      if (refusal.method === 'PUT' && value.uploadId && UPLOAD_ROOTS.some(root => refusal.input === `${root}/${encodeURIComponent(value.uploadId!)}/bytes`)) {
        safe.set(key, value.uploadId);
      } else if (refusal.method === 'POST' && UPLOAD_ROOTS.includes(refusal.input) && typeof refusal.body === 'string') {
        const body = JSON.parse(refusal.body);
        if (body.filename === value.fileName && body.byte_count === value.byteCount
          && body.destination?.kind === value.destination.kind && body.destination?.id === value.destination.id
          && body.destination?.expected_conversation_id === value.destination.expected_conversation_id) safe.set(key, true);
      }
    }
  }
  for (const owner of owners) owner();
}
