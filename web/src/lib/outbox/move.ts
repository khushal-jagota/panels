import { keepField } from "../updates/restartHandoff";
import { randomClientId } from "../clientIdentity";
import { sentMessageFrom } from "../conversation/sentMessages/codec";
import { holdsTheLine } from "../conversation/sentMessages/fate";
import { messageUploads } from "../conversation/sentMessages/parts";
import type { PendingAttachment } from "../conversation/attachmentUploads/contracts";
import { draftPrefix, isMessageDraft, type Draft } from "./drafts";
import { identity } from "./files";
import { messageKey, position } from "./messages";
import { moveOnce, nameOf, put, read } from "./storage";

const MESSAGES = "panels.sent-messages.";
const WORDS = "panels:composer-draft:";
const FILES = "panels:composer-local-sends:video:";
const EDIT = "panels.held-edit:";
const PIECES = "panels.conversation.outgoing.";
const UPLOAD = "panels.attachment-update-session:";
type Source = [string, string][];

function belongs(key: string): boolean {
  return key.startsWith(MESSAGES) || key.startsWith(EDIT) || key.startsWith(UPLOAD)
    || key.startsWith(PIECES + "review-draft:") || key.startsWith(PIECES + "voice:")
    || (key.startsWith(WORDS) && isMessageDraft(key.slice(WORDS.length)))
    || key.startsWith(FILES);
}

/** A closed tab loses session storage. Keep the small references before the first asynchronous read. */
export function stageMessages(scope: string, session: Storage, storage: Storage): void {
  const sources: Source = [];
  for (let index = 0; index < session.length; index++) {
    const key = session.key(index)!;
    if (belongs(key)) sources.push([key, session.getItem(key)!]);
  }
  if (!sources.some(([key]) => !key.startsWith(FILES) || isMessageDraft(key.slice(FILES.length)))) return;
  const name = "panels.move:" + encodeURIComponent(scope) + ":" + randomClientId();
  storage.setItem(name, JSON.stringify(sources));
  for (const [key, text] of sources) {
    if (key.startsWith(PIECES + "voice:")) keepField("panels.outbox." + key.slice(PIECES.length), text);
    if (key.startsWith(FILES) && !isMessageDraft(key.slice(FILES.length))) keepField(key, text);
    else session.removeItem(key);
  }
}

async function old(database: string, table: string, key: string, remove = false): Promise<unknown> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    if (!db.objectStoreNames.contains(table)) return undefined;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(table, remove ? "readwrite" : "readonly");
      const store = tx.objectStore(table);
      const request = remove ? store.delete(key) : store.get(key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

// A pre-outbox text draft has no ID. Its mark must survive a copied tab, even
// on HTTP. The mark identifies a snapshot without retaining the original words.
async function sourceId(key: string, snapshot: unknown[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([key, ...snapshot]));
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }
  // HTTP lacks SubtleCrypto. Use a 64-bit FNV-1a checksum for local deduplication.
  let checksum = 0xcbf29ce484222325n;
  for (const byte of bytes) checksum = BigInt.asUintN(64, (checksum ^ BigInt(byte)) * 0x100000001b3n);
  return key + ":" + bytes.length + ":" + checksum.toString(16);
}

// A bad item is recoverable, but it must never reenter the send queue.
async function setAside(key: string, text: string): Promise<void> {
  const id = nameOf("unreadable", await sourceId(key, [text]));
  await moveOnce(id, id, { key, text });
}

function readableFiles(files: unknown): files is PendingAttachment[] {
  return Array.isArray(files) && files.every(file => (file?.fileKey || file?.destination) && typeof file.fileName === "string");
}

export async function moveEntries(source: Source): Promise<void> {
  const attachments = new Set<string>();
  const pointers = new Set<string>();
  const session = source.find(([key]) => key.startsWith(UPLOAD))?.[1];
  async function bytes(files: PendingAttachment[]): Promise<[string, unknown][]> {
    const rows: [string, unknown][] = [];
    if (session) for (const file of files) {
      const id = identity(file);
      const entry = await old("panels-attachment-update-handoff", "attachments", session + ":" + id);
      if (entry) {
        rows.push([nameOf("file", id), entry]);
        attachments.add(session + ":" + id);
      }
    }
    return rows;
  }
  const drafts = new Map<string, Draft>();
  const extraEdits: [string, Draft][] = [];
  function draft(destination: string): Draft {
    const key = destination.replace(/^owner:sprint-item:/, "owner:manager:");
    if (!drafts.has(key)) drafts.set(key, { id: randomClientId(), words: "", files: [] });
    return drafts.get(key)!;
  }
  for (const [key, text] of source) {
    if (key.startsWith(WORDS)) { draft(key.slice(WORDS.length)).words = text; continue; }
    if (key.startsWith(UPLOAD)) continue;
    let value;
    try { value = JSON.parse(text); }
    catch { await setAside(key, text); continue; }
    if (key.startsWith(EDIT)) {
      let destination;
      try { [destination] = JSON.parse(key.slice(EDIT.length)); }
      catch { await setAside(key, text); continue; }
      if (typeof destination !== "string" || !value?.operationId || !readableFiles(value.files)) {
        await setAside(key, text);
        continue;
      }
      const target = draft(destination);
      if (!target.edit) target.edit = value;
      else extraEdits.push([destination.replace(/^owner:sprint-item:/, "owner:manager:"),
        { id: randomClientId(), words: "", files: [], edit: value }]);
    } else if (key.startsWith(FILES)) {
      if (!readableFiles(value)) { await setAside(key, text); continue; }
      const destination = key.slice(FILES.length);
      if (isMessageDraft(destination)) draft(destination).files = value;
      else for (const [id, file] of await bytes(value)) await moveOnce(id, id, file);
    } else if (key.startsWith(MESSAGES) || key.startsWith(PIECES)) {
      const pointer = value?.storage === "indexed_db" ? value.store_key : undefined;
      if (value?.storage === "indexed_db" && (typeof pointer !== "string" || !pointer)) {
        await setAside(key, text);
        continue;
      }
      const records = pointer ? await old("panels-conversation-outgoing", "messages", pointer) : value;
      if (!records) {
        if (pointer && await read(nameOf("imported", pointer))) continue;
        await setAside(key, text);
        continue;
      }
      if (pointer) pointers.add(pointer);
      const voice = key.startsWith(PIECES + "voice:");
      if (!voice && !Array.isArray(records)) { await setAside(key, pointer ? JSON.stringify(records) : text); continue; }
      if (key.startsWith(PIECES)) {
        const id = voice ? nameOf("voice", value.store_key) : nameOf("pieces", key.slice(PIECES.length));
        await moveOnce(id, id, voice ? records : records[0]?.content);
        continue;
      }
      const destination = key.slice(MESSAGES.length).replace(/^owner:sprint-item:/, "owner:manager:");
      await Promise.all(records.map(async (record: unknown) => {
        let message;
        try { message = sentMessageFrom(record); }
        catch { message = null; }
        if (!message) return setAside(key, JSON.stringify(record));
        if (message.fate.kind === "sending" || (message.fate.kind === "waiting" && !message.fate.paused && message.postedAtUnixMilliseconds !== undefined))
          message.fate = { kind: "checking" };
        const id = messageKey(destination, message.messageId);
        const files = await bytes(messageUploads(message));
        if (holdsTheLine(message)) files.push([position(destination, message), message.messageId]);
        await moveOnce(id, id, { destination, message, revision: 1 }, files);
      }));
    }
  }
  for (const [key, value] of [...drafts, ...extraEdits]) {
    const id = value.edit?.operationId ?? await sourceId(key, [value.words, value.files.map(identity)]);
    await moveOnce(draftPrefix(key) + value.id, "draft:" + id, value, await bytes([...value.files, ...value.edit?.files ?? []]));
  }
  // Old databases can still serve another tab. Retire only the rows we have moved.
  for (const pointer of pointers) {
    await put(nameOf("imported", pointer), true);
    await old("panels-conversation-outgoing", "messages", pointer, true);
  }
  for (const key of attachments) await old("panels-attachment-update-handoff", "attachments", key, true);
}

export async function moveStagedMessages(scope: string, storage: Storage): Promise<void> {
  const prefix = "panels.move:" + encodeURIComponent(scope) + ":";
  const names = Array.from({ length: storage.length }, (_, i) => storage.key(i)!);
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const text = storage.getItem(name);
    if (!text) continue;
    try {
      let source;
      try { source = JSON.parse(text); }
      catch { await setAside(name, text); }
      if (source) await moveEntries(source);
      storage.removeItem(name);
    } catch {
      // A storage failure leaves this batch for the next start. Committed items
      // have their marks, and unrelated work can still use the outbox.
      continue;
    }
  }
}
