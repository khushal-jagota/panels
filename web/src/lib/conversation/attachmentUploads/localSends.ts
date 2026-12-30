import { keepField } from "../../updates/restartHandoff";
/** The composer's draft files for the tab. A file still in a draft is not a sent message:
 *  sent messages and their files belong to the sent-message ledger (../sentMessages/). */
import { isMessageDraft, openDraft, saveDraft, draftFiles, withoutLocalMedia } from "../../outbox/drafts";
import { hydrateAttachmentFile } from "../../outbox/files";
import { readConversationSessionValue } from "../managerPersistence";
/** Saved drafts already use this name, so it stays. */
const PREFIX = "panels:composer-local-sends:video:";

export function rememberDraftUploads(key: string, uploads: readonly import("./contracts").PendingAttachment[]): boolean {
  try {
    const value = uploads.map(({file: _file, ...upload}) => upload.phase === "validating" && !_file ? { ...upload, phase: "ready" as const } : upload);
    if (isMessageDraft(key)) { if (!draftFiles.has(key)) draftFiles.set(key, [...uploads]); void saveDraft(key, { files: value }); return true; }
    if (!value.length) window.sessionStorage.removeItem(PREFIX + key);
    else keepField(PREFIX + key, JSON.stringify(value, withoutLocalMedia));
    return true;
  } catch { return false; }
}
export function recallDraftUploads(key: string): import("./contracts").PendingAttachment[] {
  try {
    if (isMessageDraft(key)) { void openDraft(key).catch(() => undefined); return draftFiles.get(key) ?? []; }
    const value = JSON.parse(readConversationSessionValue(PREFIX, key) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter(upload => upload && typeof upload.fileName === "string" && typeof upload.destination?.id === "string")
      .map(upload => hydrateAttachmentFile({...upload, phase: upload.phase === "local" ? "local" : upload.phase === "ready" ? "validating" : "interrupted", error: "Select the file again, then press Send."}));
  } catch { return []; }
}

export function savedUploadKeys(prefix: string): string[] {
  try {
    const storage = window.sessionStorage;
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(PREFIX + prefix)) keys.push(key.slice(PREFIX.length));
    }
    return keys;
  } catch { return []; }
}
