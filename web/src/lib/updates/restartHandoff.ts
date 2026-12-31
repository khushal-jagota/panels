import { databasesBack } from "../savedEntries";
import type { PendingAttachment } from "../conversation/attachmentUploads/contracts";

/** Only the writers of non-secret fields register them for a Mac restart. */
const FIELDS = "panels.restart-fields";

export function keepField(key: string, value: string): void {
  const keys: string[] = JSON.parse(sessionStorage.getItem(FIELDS) ?? "[]");
  if (!keys.includes(key)) sessionStorage.setItem(FIELDS, JSON.stringify([...keys, key]));
  sessionStorage.setItem(key, value);
}

/** Set beside the copy. A tab that still holds it reloaded without a restart. */
const PENDING_KEY = "panels.update-restart-pending";
/** Matches the Mac app's limit on one confirmation; an older copy belongs to no update. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface RestartCopy { scope: string; savedAt: number; entries: [string, string][]; files?: PendingAttachment[] }
export interface RestartCopyStore {
  put(copy: RestartCopy): Promise<void>;
  read(scope: string): Promise<RestartCopy | null>;
  take(scope: string): Promise<RestartCopy | null>;
}

/** A failed copy throws, and the caller keeps the workspace open. */
export async function keepForRestart(session: Storage, store: RestartCopyStore, scope: string, now = Date.now(),
  pending?: Pick<RestartCopy, "entries" | "files">): Promise<void> {
  const entries = pending?.entries ?? [];
  for (const key of JSON.parse(session.getItem(FIELDS) ?? "[]") as string[]) {
    const value = session.getItem(key);
    if (value !== null) entries.push([key, value]);
  }
  // The mark comes first: a reload in this session must never take a copy as its own.
  session.setItem(PENDING_KEY, String(now));
  await store.put({ scope, savedAt: now, entries, files: pending?.files });
}

/** The update did not restart the app. Its copy would return edits that this session has since sent or cleared. */
export async function discardRestartCopy(session: Storage, store: RestartCopyStore, scope: string): Promise<void> {
  session.removeItem(PENDING_KEY);
  await store.take(scope);
}

export async function restoreAfterRestart(session: Storage, store: RestartCopyStore, scope: string, now = Date.now(), afterRead?: (files: PendingAttachment[]) => void | Promise<void>): Promise<number> {
  const copy = await store.read(scope);
  const sameSession = session.getItem(PENDING_KEY) !== null;
  session.removeItem(PENDING_KEY);
  if (!copy) return 0;
  if (sameSession || now - copy.savedAt < 0 || now - copy.savedAt >= MAX_AGE_MS) {
    await store.take(scope);
    return 0;
  }
  let restored = 0;
  for (const [key, value] of copy.entries) {
    if (session.getItem(key) !== null) continue;
    session.setItem(key, value);
    restored++;
  }
  await afterRead?.(copy.files ?? []);
  const registered: string[] = JSON.parse(session.getItem(FIELDS) ?? "[]");
  const kept = copy.entries.map(([key]) => key).filter(key => session.getItem(key) !== null);
  session.setItem(FIELDS, JSON.stringify([...new Set([...registered, ...kept])]));
  await store.take(scope);
  return restored;
}

async function database(): Promise<IDBDatabase> {
  await databasesBack();
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("panels-update-restart", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("copies", { keyPath: "scope" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** The copy lives in the app origin's IndexedDB, which the Mac app keeps across a restart. */
export const indexedRestartCopies: RestartCopyStore = {
  async put(copy) {
    const db = await database();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction("copies", "readwrite", { durability: "strict" });
        transaction.objectStore("copies").put(copy);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally { db.close(); }
  },
  async read(scope) {
    const db = await database();
    try {
      return await new Promise<RestartCopy | null>((resolve, reject) => {
        const request = db.transaction("copies").objectStore("copies").get(scope);
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  },
  async take(scope) {
    const db = await database();
    try {
      return await new Promise<RestartCopy | null>((resolve, reject) => {
        const transaction = db.transaction("copies", "readwrite");
        const store = transaction.objectStore("copies");
        const request = store.get(scope);
        request.onsuccess = () => { if (request.result) store.delete(scope); };
        transaction.oncomplete = () => resolve((request.result as RestartCopy | undefined) ?? null);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally { db.close(); }
  },
};
