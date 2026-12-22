/** The one store of sent messages. A ledger is kept for the tab in sessionStorage, and a
 *  ledger that carries files keeps its bytes in IndexedDB, with a short pointer in
 *  sessionStorage. A person's words must survive a reload, so a message is saved before it
 *  goes. */
import { mediaSizeOf } from "../../mediaFrame";
import { conversationFileMediaType } from "../pendingFiles";
import { hydrateAttachmentFile } from "../attachmentUploads/updateHandoff";
import type { PendingAttachment } from "../attachmentUploads/contracts";
import type { MessagePiece, PromptDeliveryMode, SentMessagePiece } from "../wire";
import { randomClientId } from "../../clientIdentity";
import { completeMessage, messageUploads, type MessagePart } from "./parts";
import type { SentMessage, SentMessageFate } from "./fate";
import type { RunSelection } from "../composer";
import type { VoiceRecording } from "../voiceCapture";

const LEDGER_PREFIX = "panels.sent-messages.";
/** Review drafts keep their attachments in this store too, under their own keys. */
const DRAFT_PREFIX = "panels.conversation.outgoing.";
const DATABASE = "panels-conversation-outgoing";
const STORE = "messages";
/** Fields that name this page's own memory. A reload cannot use them. */
const LOCAL_ONLY = new Set(["file", "previewUrl", "localVideoUrl"]);

export type DurableStore = {
  read: (key: string) => Promise<unknown>;
  write: (key: string, value: unknown) => Promise<void>;
  remove: (key: string) => Promise<void>;
};

let database: Promise<IDBDatabase> | null = null;
function openDatabase(): Promise<IDBDatabase> {
  if (database) return database;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
  database = opening;
  // A failed open is not kept, so the next use opens the database again.
  opening.catch(() => { if (database === opening) database = null; });
  return opening;
}
function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}
async function transact(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest): Promise<unknown> {
  const opened = await openDatabase();
  let transaction: IDBTransaction;
  // The browser can close an open database. The next use opens it again.
  try { transaction = opened.transaction(STORE, mode); }
  catch (error) { database = null; throw error; }
  const completed = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
  const result = await done(act(transaction.objectStore(STORE)));
  await completed;
  return result;
}
let fileStore: DurableStore = {
  read: key => transact("readonly", store => store.get(key)),
  write: async (key, value) => { await transact("readwrite", store => store.put(value, key)); },
  remove: async key => { await transact("readwrite", store => store.delete(key)); }
};
const tails = new Map<string, Promise<boolean>>();

/** Replace IndexedDB only inside a test. A real tab always uses its private database. */
export function setSentMessageFileStoreForTest(store: DurableStore): void {
  fileStore = store;
  tails.clear();
}

/** The released build reads a pointer only when it lists `reservations`, so the empty list stays. */
type Pointer = { storage: "indexed_db"; store_key: string; reservations: [] };

function readSession(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}
function pointerFrom(stored: string | null): Pointer | null {
  if (stored === null) return null;
  try {
    const value = JSON.parse(stored) as Partial<Pointer>;
    if (value?.storage !== "indexed_db" || typeof value.store_key !== "string") return null;
    return value as Pointer;
  } catch { return null; }
}

function serializable(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (name, entry) => LOCAL_ONLY.has(name) ? undefined : entry));
}

/** One message as it is saved: live upload handles become their saved fields. An upload keeps
 *  its saved name "video" in the attachment order, the only one the released build knows. */
function saved(message: SentMessage): unknown {
  const { composerAttempt, ...rest } = completeMessage(message);
  const order = composerAttempt?.draftBeforeSend.attachmentOrder?.map(item => item.kind === "upload" ? { ...item, kind: "video" } : item);
  return serializable({
    ...rest,
    ...(composerAttempt ? { composerAttempt: { ...composerAttempt,
      draftBeforeSend: { ...composerAttempt.draftBeforeSend, pendingUploads: undefined, attachmentOrder: order } } } : {})
  });
}

function carriesFiles(messages: readonly SentMessage[]): boolean {
  return messages.some(message => message.content.some(part => part.piece === "file" && "data" in part)
    || (message.composerAttempt?.draftBeforeSend.pendingFiles.length ?? 0) > 0);
}

async function write(key: string, messages: readonly SentMessage[]): Promise<boolean> {
  const sessionKey = LEDGER_PREFIX + key;
  const previous = pointerFrom(readSession(sessionKey));
  if (messages.length === 0) {
    try { window.sessionStorage.removeItem(sessionKey); } catch { return false; }
    if (previous) await fileStore.remove(previous.store_key).catch(() => undefined);
    return true;
  }
  const value = messages.map(saved);
  if (carriesFiles(messages)) {
    const storeKey = key + ":" + randomClientId();
    try {
      await fileStore.write(storeKey, value);
      const pointer: Pointer = { storage: "indexed_db", store_key: storeKey, reservations: [] };
      window.sessionStorage.setItem(sessionKey, JSON.stringify(pointer));
    } catch {
      await fileStore.remove(storeKey).catch(() => undefined);
      return false;
    }
    if (previous) await fileStore.remove(previous.store_key).catch(() => undefined);
    return true;
  }
  try { window.sessionStorage.setItem(sessionKey, JSON.stringify(value)); }
  catch { return false; }
  if (previous) await fileStore.remove(previous.store_key).catch(() => undefined);
  return true;
}

/** Save a ledger. Writes for one key run in order, and the answer says whether it held. */
export function saveSentMessages(key: string, messages: readonly SentMessage[] | (() => readonly SentMessage[]),
  onSaved?: () => void): Promise<boolean> {
  const next = (tails.get(key) ?? Promise.resolve(true)).then(async () => {
    const saved = await write(key, typeof messages === "function" ? messages() : messages);
    if (saved) onSaved?.();
    return saved;
  });
  tails.set(key, next);
  return next.finally(() => { if (tails.get(key) === next) tails.delete(key); });
}

/** What is saved under a key. It throws when the saved file could not be read: that is not an
 *  empty list, and a save made from an empty list would delete the file. */
async function readStored(sessionKey: string): Promise<unknown[]> {
  const stored = readSession(sessionKey);
  const pointer = pointerFrom(stored);
  let value: unknown = [];
  if (pointer) {
    try { value = await fileStore.read(pointer.store_key); }
    catch { throw new Error("The files saved in this browser could not be read. Try again."); }
  } else if (stored !== null) {
    try { value = JSON.parse(stored); } catch { /* Words nobody can make sense of. */ }
  }
  return Array.isArray(value) ? value : [];
}

/** What this tab saved under a ledger key. A request in flight when the page went away comes
 *  back as `checking`: home is asked what became of it. A send that never went takes its place
 *  in the line again, and its files start again from the bytes this tab kept. Throws when the
 *  saved list could not be read. */
export async function recallSentMessages(key: string): Promise<SentMessage[]> {
  await tails.get(key);
  return (await readStored(LEDGER_PREFIX + key)).flatMap(entry => {
    const message = sentMessageFrom(entry);
    return message ? [recalled(message)] : [];
  });
}

export const KEPT_NOTE = "This message was kept in the browser. Try again or edit it before sending.";

export function recalled(message: SentMessage): SentMessage {
  // A file still on its way comes back with the bytes this tab kept, when it kept them. The
  // ledger starts it again, or lets its message step out when the bytes are gone.
  const complete = completeMessage(message);
  const fate: SentMessageFate = message.fate.kind === "sending" ? { kind: "checking" } : message.fate;
  const content = complete.content.map(part => {
    const upload = part.transfer;
    if (!upload) return part;
    // A repeat uses the exact submitted token, even when the update handoff is validating a draft.
    if (fate.kind !== "waiting" && upload.phase === "ready" && upload.uploadId) return part;
    return { ...part, transfer: hydrateAttachmentFile({ ...upload,
      phase: upload.phase === "ready" ? "ready" : "interrupted",
      error: upload.phase === "ready" ? undefined : "Select the file again, then press Send." }) };
  });
  const result = { ...complete, content, restored: true, fate };
  const attempt = message.composerAttempt;
  if (attempt) result.composerAttempt = { ...attempt, draftBeforeSend: { ...attempt.draftBeforeSend,
    pendingUploads: messageUploads(result) } };
  return result;
}

// --- reading a saved message back ------------------------------------------------------------

const MODES: readonly PromptDeliveryMode[] = ["queue", "send_now", "steer"];
const FATES = ["waiting", "sending", "checking", "no_answer", "accepted", "held", "delivered", "refused", "uncertain"];

function fateFrom(value: unknown): SentMessageFate | null {
  if (!value || typeof value !== "object") return null;
  const fate = value as Record<string, unknown>;
  if (typeof fate.kind !== "string" || !FATES.includes(fate.kind)) return null;
  if (fate.kind === "refused") return { kind: "refused", reason: typeof fate.reason === "string" ? fate.reason : "The message was not sent.",
    ...(typeof fate.detail === "string" ? { detail: fate.detail } : {}), ...(fate.machineOffline === true ? { machineOffline: true } : {}),
    ...(fate.local === true ? { local: true } : {}), ...(fate.rowOnly === true ? { rowOnly: true } : {}),
    ...(fate.code === "agent_not_installed" || fate.code === "no_agent_installed" ? { code: fate.code } : {}),
    ...(fate.savedSessionMissing === true ? { savedSessionMissing: true } : {}),
    ...(fate.attachmentNotSupported === true ? { attachmentNotSupported: true } : {}) };
  if (fate.kind === "held") return { kind: "held", heldPromptId: typeof fate.heldPromptId === "string" ? fate.heldPromptId : null,
    position: typeof fate.position === "number" ? fate.position : 0, count: typeof fate.count === "number" ? fate.count : 0,
    queueReason: typeof fate.queueReason === "string" ? fate.queueReason as never : null };
  if (fate.kind === "waiting") return typeof fate.paused === "string" ? { kind: "waiting", paused: fate.paused } : { kind: "waiting" };
  if (fate.kind === "no_answer") return fate.neverArrived === true ? { kind: "no_answer", neverArrived: true } : { kind: "no_answer" };
  return { kind: fate.kind } as SentMessageFate;
}

/** A saved message, or null when it cannot be read. A pick or extra that cannot be read is
 *  dropped: the words a person handed over survive a stored value nobody can make sense of. */
export function sentMessageFrom(entry: unknown): SentMessage | null {
  if (!entry || typeof entry !== "object") return null;
  const held = entry as Record<string, unknown>;
  const fate = fateFrom(held.fate);
  if (typeof held.messageId !== "string" || held.messageId === "" || fate === null) return null;
  if (!Array.isArray(held.content)) return null;
  const content = held.content.flatMap((part): MessagePart[] => {
    if (part?.piece === "attachment_upload" && part.transfer?.destination && typeof part.transfer.fileName === "string")
      return [part];
    const read = sentMessagePieceFrom(part);
    return read ? [{ ...read, ...(part.stored?.stored_file_id ? { stored: part.stored } : {}) }] : [];
  });
  if (content.length !== held.content.length) return null;
  if (typeof held.senderLabel !== "string" || typeof held.sentAtUnixMilliseconds !== "number") return null;
  const mode = held.mode === "run_when_free" ? "queue" : held.mode;
  if (!MODES.includes(mode as PromptDeliveryMode)) return null;
  const request = held.request && typeof held.request === "object" ? held.request as SentMessage["request"] : undefined;
  return {
    messageId: held.messageId,
    restored: true,
    conversationId: typeof held.conversationId === "string" ? held.conversationId : null,
    content, senderLabel: held.senderLabel, mode: mode as PromptDeliveryMode,
    sentAtUnixMilliseconds: held.sentAtUnixMilliseconds, fate,
    ...(request ? { request } : {}),
    ...(typeof held.displayMessageId === "string" ? { displayMessageId: held.displayMessageId } : {}),
    ...(typeof held.sentFrom === "string" ? { sentFrom: held.sentFrom } : {}),
    ...(held.queueWhilePending === true ? { queueWhilePending: true } : {}),
    ...runSelectionEntry(held),
    ...(Array.isArray(held.uploads) ? { uploads: held.uploads as PendingAttachment[] } : {}),
    ...(held.composerAttempt && typeof held.composerAttempt === "object" ? { composerAttempt: held.composerAttempt as SentMessage["composerAttempt"] } : {})
  };
}

/** A stored pick, whole, or none. Earlier builds stored it as `picks` or as loose
 *  `picked*` fields. Only a stored backend and model together make a pick; anything less
 *  sends no pick, so the conversation keeps what it runs. */
function storedRunSelection(held: Record<string, unknown>): RunSelection | null {
  const picks = (held.picks ?? {}) as Record<string, unknown>;
  const stored = (held.runSelection ?? {
    backendKey: picks.backendKey ?? held.pickedBackend,
    model: picks.model ?? held.pickedModel,
    reasoningEffort: picks.reasoningEffort ?? held.pickedReasoningEffort ?? null
  }) as Record<string, unknown>;
  const { backendKey, model, reasoningEffort } = stored;
  if (typeof backendKey !== "string" || backendKey === "" || typeof model !== "string") return null;
  if (reasoningEffort !== null && typeof reasoningEffort !== "string") return null;
  return { backendKey, model, reasoningEffort };
}
export function runSelectionEntry(held: Record<string, unknown>): { runSelection?: RunSelection } {
  const runSelection = storedRunSelection(held);
  return runSelection === null ? {} : { runSelection };
}

export function sentMessagePieceFrom(value: unknown): SentMessagePiece | null {
  if (value === null || typeof value !== "object") return null;
  const piece = value as Record<string, unknown>;
  if ((piece.piece === "video_upload" || piece.piece === "attachment_upload") && typeof piece.upload_id === "string" && piece.upload_id !== "") {
    // A picture's or video's measured size stays with it, so a message sent after a restore keeps its box.
    return { piece: piece.piece, upload_id: piece.upload_id, ...(mediaSizeOf(piece as { width?: number; height?: number }) ?? {}) };
  }
  if (piece.piece === "text") return typeof piece.text === "string" ? { piece: "text", text: piece.text } : null;
  if (piece.piece === "file" && typeof piece.data === "string" && piece.data !== "" && typeof piece.media_type === "string"
    && typeof piece.file_name === "string" && piece.file_name !== "" && conversationFileMediaType(piece.file_name) === piece.media_type) {
    return { piece: "file", data: piece.data, media_type: piece.media_type, file_name: piece.file_name };
  }
  if (piece.piece !== "image" || typeof piece.data !== "string" || piece.data === "" || typeof piece.media_type !== "string"
    || !piece.media_type.toLowerCase().startsWith("image/") || (piece.file_name !== undefined && typeof piece.file_name !== "string")) return null;
  return { piece: "image", data: piece.data, media_type: piece.media_type, ...(piece.file_name === undefined ? {} : { file_name: piece.file_name }) };
}

// --- Review draft attachments ----------------------------------------------------------------

/** Keep a Review draft's attachments for the tab. Files go to IndexedDB, as sends do. */
export function saveDraftPieces(key: string, pieces: readonly SentMessagePiece[]): Promise<boolean> {
  const sessionKey = DRAFT_PREFIX + key;
  const next = (tails.get(sessionKey) ?? Promise.resolve(true)).then(async () => {
    const previous = pointerFrom(readSession(sessionKey));
    const value = pieces.length ? [{ messageId: "draft", content: pieces }] : [];
    if (!value.length) {
      try { window.sessionStorage.removeItem(sessionKey); } catch { /* best effort */ }
      if (previous) await fileStore.remove(previous.store_key).catch(() => undefined);
      return true;
    }
    if (pieces.some(piece => piece.piece === "file")) {
      const storeKey = previous?.store_key ?? `${key}:draft`;
      try {
        await fileStore.write(storeKey, value);
        const pointer: Pointer = { storage: "indexed_db", store_key: storeKey, reservations: [] };
        window.sessionStorage.setItem(sessionKey, JSON.stringify(pointer));
        return true;
      } catch { return false; }
    }
    try { window.sessionStorage.setItem(sessionKey, JSON.stringify(value)); } catch { return true; }
    if (previous) await fileStore.remove(previous.store_key).catch(() => undefined);
    return true;
  });
  tails.set(sessionKey, next);
  return next.finally(() => { if (tails.get(sessionKey) === next) tails.delete(sessionKey); });
}

/** Throws when the saved draft could not be read. */
export async function readDraftPieces(key: string): Promise<SentMessagePiece[]> {
  await tails.get(DRAFT_PREFIX + key);
  const [first] = await readStored(DRAFT_PREFIX + key);
  const content = (first as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? content.flatMap(piece => { const read = sentMessagePieceFrom(piece); return read ? [read] : []; }) : [];
}

// --- Voice recordings that wait for their words ----------------------------------------------

const voiceKey = (draftKey: string) => `${DRAFT_PREFIX}voice:${draftKey}`;

/** Only one tab shows a recording. A duplicated tab copies the pointer, and it waits here until
 *  the tab that recorded has gone. */
function holdInThisTab(storeKey: string): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.locks) return Promise.resolve();
  return new Promise(held => {
    void navigator.locks.request(storeKey, () => { held(); return new Promise<never>(() => {}); }).catch(() => held());
  });
}

/** Keep a draft's recording for this tab. The answer says whether it held. */
export async function saveVoiceRecording(draftKey: string, recording: VoiceRecording): Promise<boolean> {
  const storeKey = `voice:${draftKey}:${randomClientId()}`;
  try {
    void holdInThisTab(storeKey);
    await fileStore.write(storeKey, recording);
    const pointer: Pointer = { storage: "indexed_db", store_key: storeKey, reservations: [] };
    window.sessionStorage.setItem(voiceKey(draftKey), JSON.stringify(pointer));
    return true;
  } catch {
    await fileStore.remove(storeKey).catch(() => undefined);
    return false;
  }
}

export async function forgetVoiceRecording(draftKey: string): Promise<void> {
  const pointer = pointerFrom(readSession(voiceKey(draftKey)));
  if (!pointer) return;
  window.sessionStorage.removeItem(voiceKey(draftKey));
  await fileStore.remove(pointer.store_key).catch(() => undefined);
}

/** The recording that a reload of this tab left behind. */
export async function recallVoiceRecording(draftKey: string): Promise<VoiceRecording | null> {
  const pointer = pointerFrom(readSession(voiceKey(draftKey)));
  if (!pointer) return null;
  await holdInThisTab(pointer.store_key);
  return await fileStore.read(pointer.store_key).catch(() => null) as VoiceRecording | undefined ?? null;
}
