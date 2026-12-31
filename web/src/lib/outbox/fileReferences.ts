import { isAppProtocol } from "../../../../server/shared/appAddress";
import type { SavedDecision } from "../review/contracts";
import type { Draft } from "./drafts";
import type { Entry } from "./messages";
import type { PendingAttachment } from "../conversation/attachmentUploads/contracts";
import { messageUploads } from "../conversation/sentMessages/parts";
import { items, nameOf, range } from "./storage";

export function identity(value: PendingAttachment): string {
  return value.fileKey ?? JSON.stringify([value.destination.kind, value.destination.id, value.destination.expected_conversation_id, value.id, value.fileName]);
}

// Read the other tabs' work and delete in the same transaction. An edit can move
// a file between the line and a draft without leaving a gap for cleanup.
export function deleteUnusedFiles(keys: string[], confirmed?: string): Promise<Set<string>> {
  const unused = new Set(keys);
  for (const saved of decisionsWithFiles()) {
    if (saved.operationId === confirmed) continue;
    for (const key of Object.values(saved.fileKeys ?? {})) unused.delete(key);
  }
  return items("readwrite", store => {
    const keep = (file: PendingAttachment) => unused.delete(identity(file));
    const drafts = store.getAll(range(nameOf("draft")));
    const messages = store.getAll(range(nameOf("message")));
    messages.onsuccess = () => {
      for (const draft of drafts.result as Draft[]) {
        draft.files.forEach(keep);
        draft.edit?.files.forEach(keep);
      }
      for (const { message } of messages.result as Entry[]) messageUploads(message).forEach(keep);
      for (const id of unused) store.delete(nameOf("file", id));
    };
    return () => unused;
  });
}

// Only the Mac app has a single window by construction. The browser asks its
// service worker after restore, so a missing or older worker never blocks sends.
async function onlyWindow(): Promise<boolean> {
  if (isAppProtocol(location.protocol)) return true;
  if (!navigator.serviceWorker) return false;
  const { active } = await navigator.serviceWorker.ready;
  if (!active) return false;
  const channel = new MessageChannel();
  return new Promise(resolve => {
    channel.port1.onmessage = event => { channel.port1.close(); resolve(event.data === true); };
    active.postMessage("check-outbox-windows", [channel.port2]);
  });
}

// Older copies can predate the upload ID. A pending or returned decision from
// that build can only identify its Ticket, so keep its candidates together.
export async function unusedFiles(savedFiles: PendingAttachment[]): Promise<string[]> {
  if (!await onlyWindow()) return [];
  const files = new Set<string>(), tickets = new Set<string>();
  for (let i = 0; i < sessionStorage.length; i++) {
    const key = sessionStorage.key(i)!;
    if (key.startsWith("panels:composer-local-sends:video:") || key.startsWith("panels.pending-draft:")) {
      const value = JSON.parse(sessionStorage.getItem(key)!);
      const draft = Array.isArray(value) ? { files: value } : value;
      for (const file of [...draft.files, ...(draft.edit?.files ?? [])]) files.add(identity(file));
    }
  }
  for (const saved of decisionsWithFiles()) {
    if (!saved.fileKeys || Object.keys(saved.fileKeys).length < saved.attachmentCount!) tickets.add(saved.ticketId);
  }
  return savedFiles.filter(file => !files.has(identity(file)) && !tickets.has(file.destination.id)).map(identity);
}

function* decisionsWithFiles(): Generator<SavedDecision> {
  const storage = window.localStorage;
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)!;
    if (!/^panels:(outbox:decisions(-returned)?|decision-(operation|returned):v1):/.test(key)) continue;
    const saved: SavedDecision = JSON.parse(storage.getItem(key)!);
    if (saved.attachmentCount) yield saved;
  }
}
