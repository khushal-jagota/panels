import { SvelteMap } from "svelte/reactivity";
import { isRemovedHere } from "../deviceRemoval";
import { randomClientId } from "../clientIdentity";
import type { HeldEdit } from "../conversation/sentMessages/heldEdit";
import type { PendingAttachment } from "../conversation/attachmentUploads/contracts";
import { messageUploads } from "../conversation/sentMessages/parts";
import type { SentMessage } from "../conversation/sentMessages/fate";
import { identity, hydrateAttachmentFile } from "./files";
import { claim } from "./lock";
import { items, list, messagesReady, nameOf, put, range, read } from "./storage";

export type Draft = { id: string; words: string; files: PendingAttachment[]; edit?: HeldEdit };
export const draftPrefix = (key: string) => nameOf("draft", encodeURIComponent(key) + ":");
// Question answers and Settings share the text box. Only chat messages enter durable storage.
export function isMessageDraft(key: string): boolean {
  return /^owner:(chief|(manager|ticket):[^:]+)(:late:\d+)?$/.test(key);
}
const LATE = ":late:";
/** A message that came in under an open Review card has a box of its own. */
export const lateDraftKey = (key: string, after: number | "") => key + LATE + after;
export const draftWords = new SvelteMap<string, string>();
export const draftFiles = new SvelteMap<string, PendingAttachment[]>();
type Owned = {
  value: Draft; ready: Promise<void>; tail: Promise<void>; touched: boolean;
  release?: () => void; pending?: Draft;
};
const opened = new Map<string, Owned>();

const pendingPrefix = "panels.pending-draft:";
const pendingKey = (key: string) => pendingPrefix + key;

/** Capture only uncommitted chat drafts, without releasing the live window. */
export function pendingDrafts(): [string, string][] {
  if (isRemovedHere()) return [];
  const entries = new Map<string, string>();
  // A reload can leave a draft in this tab before navigation lets the box read it.
  for (let i = 0; i < sessionStorage.length; i++) {
    const key = sessionStorage.key(i)!;
    if (key.startsWith(pendingPrefix) && isMessageDraft(key.slice(pendingPrefix.length)))
      entries.set(key, sessionStorage.getItem(key)!);
  }
  for (const [key, owned] of opened) {
    if (owned.pending && isMessageDraft(key)) entries.set(pendingKey(key), JSON.stringify(owned.pending));
  }
  return [...entries];
}

function leave(key: string, owned: Owned, event: PageTransitionEvent): void {
  // Save just the last uncommitted snapshot, even if the home is still unknown.
  // A live tab must not hand its words to a duplicate via session storage.
  if (owned.pending && isMessageDraft(key) && !isRemovedHere()) {
    sessionStorage.setItem(pendingKey(key), JSON.stringify(owned.pending));
  }
  owned.release?.();
  if (!event.persisted) return;
  window.addEventListener("pageshow", () => {
    if (opened.get(key) !== owned) return;
    opened.delete(key);
    draftWords.delete(key);
    draftFiles.delete(key);
    open(key);
  }, { once: true });
}

/** One window holds a draft until it closes. A copied session key is only a preference. */
async function restore(key: string, owned: Owned): Promise<void> {
  await messagesReady();
  const pending = sessionStorage.getItem(pendingKey(key));
  const prefix = draftPrefix(key);
  if (pending) {
    const draft: Draft = JSON.parse(pending);
    const release = await claim(prefix + draft.id, false);
    if (release) {
      try { await writeDraft(key, draft); }
      finally { release(); }
    }
    if (sessionStorage.getItem(pendingKey(key)) === pending) sessionStorage.removeItem(pendingKey(key));
    sessionStorage.setItem(prefix, draft.id);
  }
  const drafts = await list<Draft>(prefix);
  const preferred = sessionStorage.getItem(prefix);
  drafts.sort((a,b) => Number(b.id === preferred) - Number(a.id === preferred));
  for (const draft of drafts) {
    if (owned.touched) break;
    const release = await claim(prefix + draft.id, false);
    if (!release) continue;
    const saved = await read<Draft>(prefix + draft.id).catch(error => { release(); throw error; });
    if (!saved || owned.touched) { release(); continue; }
    owned.release = release;
    if (saved.edit) saved.edit.files = saved.edit.files.map(hydrateAttachmentFile);
    owned.value = saved;
    draftWords.set(key, saved.words);
    draftFiles.set(key, saved.files.map(file => hydrateAttachmentFile({
      ...file, phase: file.phase === "local" ? "local" : file.phase === "ready" ? "validating" : "interrupted"
    })));
    sessionStorage.setItem(prefix, saved.id);
    return;
  }
  owned.release = await claim(prefix + owned.value.id);
  sessionStorage.setItem(prefix, owned.value.id);
}

function open(key: string): Owned {
  let owned = opened.get(key);
  if (!owned) {
    owned = { value: { id: randomClientId(), words: "", files: [] }, ready: Promise.resolve(), tail: Promise.resolve(), touched: false };
    opened.set(key, owned);
    const current = owned;
    window.addEventListener("pagehide", event => leave(key, current, event), { once: true });
    owned.ready = restore(key, owned).catch(() => { throw new Error("The files saved in this browser could not be read. Try again."); });
    void owned.ready.catch(() => { opened.delete(key); });
  }
  return owned;
}

/** The late drafts of this owner: open here, left by a reload, or saved. */
export async function lateDraftKeys(key: string): Promise<string[]> {
  await messagesReady();
  const late = key + LATE;
  const start = nameOf("draft");
  const saved = await items("readonly", store => {
    const request = store.getAllKeys(range(start + encodeURIComponent(late)));
    return () => request.result as string[];
  });
  const pending = pendingDrafts().map(([name]) => name.slice(pendingPrefix.length));
  return [...new Set([...opened.keys(), ...pending, ...saved.map(name => decodeURIComponent(name.slice(start.length, name.lastIndexOf(":"))))])]
    .filter(name => name.startsWith(late));
}

export function openDraft(key: string): Promise<void> { return open(key).ready; }

function writeDraft(key: string, value: Draft): Promise<void> {
  return put(draftPrefix(key) + value.id, value.words || value.files.length || value.edit ? value : undefined);
}

/** A `blob:` address ends with its page. The address of a file on the server stays. */
export function withoutLocalMedia(field: string, entry: unknown): unknown {
  return field === "file" || (["previewUrl", "localVideoUrl"].includes(field) && String(entry).startsWith("blob:")) ? undefined : entry;
}

function snapshot(draft: Draft): Draft {
  return JSON.parse(JSON.stringify(draft, withoutLocalMedia));
}

/** A withdrawal from another conversation must not replace the current words. */
export async function finishEarlierEdit(key: string, edit: HeldEdit): Promise<void> {
  const owned = open(key);
  await owned.tail;
  const previous = snapshot({ id: randomClientId(), words: edit.words, files: edit.files });
  const current = snapshot({ ...owned.value, edit: undefined });
  // Writes from typing during this commit must not put the finished edit back.
  owned.value.edit = undefined;
  owned.tail = items("readwrite", store => {
    store.put(previous, draftPrefix(key) + previous.id);
    if (current.words || current.files.length) store.put(current, draftPrefix(key) + current.id);
    else store.delete(draftPrefix(key) + current.id);
    return () => undefined;
  }).catch(error => {
    owned.value.edit = edit;
    throw error;
  });
  await owned.tail;
}

/** Reserve this tab's empty box for the same transaction that removes a waiting message. */
export async function prepareEdit(key: string, words: string, files: PendingAttachment[]) {
  const owned = open(key);
  await owned.ready;
  await owned.tail;
  const { value } = owned;
  const empty = () => !value.words && !value.files.length && !value.edit;
  if (!empty()) return;
  return {
    key: draftPrefix(key) + value.id,
    value: snapshot({ id: value.id, words, files }),
    empty,
    publish() {
      Object.assign(value, { words, files });
      draftWords.set(key, words);
      draftFiles.set(key, files);
    }
  };
}

export function saveDraft(key: string, change: Partial<Draft>): Promise<void> {
  const owned = open(key);
  owned.touched = true;
  Object.assign(owned.value, change);
  const value = snapshot(owned.value);
  owned.pending = value;
  const save = owned.tail.catch(() => undefined).then(async () => {
    await owned.ready;
    await writeDraft(key, value);
    if (owned.pending === value) owned.pending = undefined;
  });
  owned.tail = save;
  void save.catch(() => undefined);
  return save;
}

export async function savedEdit(key: string): Promise<HeldEdit | undefined> {
  const owned = open(key);
  await owned.ready;
  return owned.value.edit;
}

export async function flushDrafts(): Promise<void> {
  await Promise.all([...opened.values()].map(owned => owned.tail));
}

/** A write that is still on its way would put the sent words back after the send. */
export async function draftWritten(key: string): Promise<void> {
  await opened.get(key)?.tail.catch(() => undefined);
}

/** The committed message replaces only the submitting window's unchanged draft.
 * A close before the composer clears must not offer those words a second time. */
export function releaseSubmitted(store: IDBObjectStore, key: string, message: SentMessage): void {
  const owned = opened.get(key);
  if (!owned || (!message.composerAttempt && !message.sentFrom)) return;
  const draft = owned.value;
  const words = message.composerAttempt?.draftBeforeSend.text ??
    message.content.flatMap(piece => piece.piece === "text" ? [piece.text] : []).join("\n\n");
  const files = messageUploads(message);
  if (draft.edit || words.trim() !== draft.words.trim() || files.length !== draft.files.length ||
    files.some((file, i) => identity(file) !== identity(draft.files[i]!))) return;
  store.delete(draftPrefix(key) + draft.id);
}
