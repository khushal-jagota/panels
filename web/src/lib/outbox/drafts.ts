import { SvelteMap } from "svelte/reactivity";
import { randomClientId } from "../clientIdentity";
import type { HeldEdit } from "../conversation/sentMessages/heldEdit";
import type { PendingAttachment } from "../conversation/attachmentUploads/contracts";
import { messageUploads } from "../conversation/sentMessages/parts";
import type { SentMessage } from "../conversation/sentMessages/fate";
import { identity, hydrateAttachmentFile } from "./files";
import { claim } from "./lock";
import { list, messagesReady, nameOf, put, read } from "./storage";

export type Draft = { id: string; words: string; files: PendingAttachment[]; edit?: HeldEdit };
export const draftPrefix = (key: string) => nameOf("draft", encodeURIComponent(key) + ":");
// Question answers and Settings share the text box. Only chat messages enter durable storage.
export function isMessageDraft(key: string): boolean {
  return /^owner:(chief|(manager|ticket):[^:]+)$/.test(key);
}
export const draftWords = new SvelteMap<string, string>();
export const draftFiles = new SvelteMap<string, PendingAttachment[]>();
type Owned = { value: Draft; ready: Promise<void>; tail: Promise<void>; touched: boolean };
const opened = new Map<string, Owned>();

/** One window holds a draft until it closes. A copied session key is only a preference. */
async function restore(key: string, owned: Owned): Promise<void> {
  await messagesReady();
  const prefix = draftPrefix(key);
  const preferred = sessionStorage.getItem(prefix);
  const drafts = await list<Draft>(prefix);
  drafts.sort((a,b) => Number(b.id === preferred) - Number(a.id === preferred));
  for (const draft of drafts) {
    if (owned.touched) break;
    const release = await claim(prefix + draft.id, false);
    if (!release) continue;
    const saved = await read<Draft>(prefix + draft.id).catch(error => { release(); throw error; });
    if (!saved || owned.touched) { release(); continue; }
    window.addEventListener("pagehide", release, { once: true });
    if (saved.edit) saved.edit.files = saved.edit.files.map(hydrateAttachmentFile);
    owned.value = saved;
    draftWords.set(key, saved.words);
    draftFiles.set(key, saved.files.map(file => hydrateAttachmentFile({
      ...file, phase: file.phase === "ready" ? "validating" : "interrupted"
    })));
    sessionStorage.setItem(prefix, saved.id);
    return;
  }
  const release = await claim(prefix + owned.value.id);
  if (release) window.addEventListener("pagehide", release, { once: true });
  sessionStorage.setItem(prefix, owned.value.id);
}

function open(key: string): Owned {
  let owned = opened.get(key);
  if (!owned) {
    owned = { value: { id: randomClientId(), words: "", files: [] }, ready: Promise.resolve(), tail: Promise.resolve(), touched: false };
    opened.set(key, owned);
    owned.ready = restore(key, owned).catch(() => { throw new Error("The files saved in this browser could not be read. Try again."); });
    void owned.ready.catch(() => { opened.delete(key); });
  }
  return owned;
}

export function openDraft(key: string): Promise<void> { return open(key).ready; }

export function saveDraft(key: string, change: Partial<Draft>): Promise<void> {
  const owned = open(key);
  owned.touched = true;
  Object.assign(owned.value, change);
  const value: Draft = JSON.parse(JSON.stringify(owned.value, (field, entry) =>
    ["file", "previewUrl", "localVideoUrl"].includes(field) ? undefined : entry));
  const save = owned.tail.catch(() => undefined).then(async () => {
    await owned.ready;
    await put(draftPrefix(key) + value.id, value.words || value.files.length || value.edit ? value : undefined);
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
