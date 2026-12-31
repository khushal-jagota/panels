import type { PendingAttachment } from "../conversation/attachmentUploads/contracts";
import { identity, letGoOfSentFile } from "./files";
import { messageUploads } from "../conversation/sentMessages/parts";
import { draftWritten, prepareEdit, releaseSubmitted } from "./drafts";
import { recalled, saved } from "../conversation/sentMessages/codec";
import { holdsTheLine, type SentMessage } from "../conversation/sentMessages/fate";
import { items, list, messagesReady, nameOf, range, read } from "./storage";

export type Entry = { destination: string; message: SentMessage; revision: number };
export const messageKey = (destination: string, id = "") => nameOf("message", encodeURIComponent(destination) + ":" + id);
const line = (destination: string) => nameOf("line", encodeURIComponent(destination) + ":");
export function position(destination: string, message: SentMessage): string {
  return line(destination) + String(message.sentAtUnixMilliseconds).padStart(16, "0") + ":" + message.messageId;
}

export async function entries(destination: string): Promise<Entry[]> {
  await messagesReady();
  try {
    return await list<Entry>(messageKey(destination));
  } catch { throw new Error("The files saved in this browser could not be read. Try again."); }
}

export function firstWaiting(destination: string): Promise<string | undefined> {
  return items("readonly", store => {
    const first = store.get(range(line(destination)));
    return () => first.result;
  });
}

let channel: BroadcastChannel | undefined;
export function listenToMessages(changed: (destination: string, ids: string[]) => void): () => void {
  channel = new BroadcastChannel("panels-message-outbox");
  channel.onmessage = ({ data }) => {
    if (data.scope === nameOf("message")) changed(data.destination, data.ids);
  };
  return () => channel?.close();
}

/** Each ledger writes only entries it changed. A stale tab cannot replace another tab's answer. */
export class MessageQueue {
  #tail = Promise.resolve(true);
  #seen = new Map<string, { revision: number; message: SentMessage }>();
  constructor(readonly destination: string, private changed: (ids: string[]) => void) {}

  async load(): Promise<SentMessage[]> {
    return (await entries(this.destination)).sort((a,b) => a.message.sentAtUnixMilliseconds - b.message.sentAtUnixMilliseconds)
      .map(entry => this.observe(entry));
  }

  observe(entry: Entry): SentMessage {
    const message = recalled(entry.message);
    this.#seen.set(message.messageId, { revision: entry.revision, message });
    return message;
  }

  /** A new text message can claim an empty line in the same commit that admits it. */
  begin(message: SentMessage, draftKey: string, admit: (sending: SentMessage) => void): Promise<SentMessage | undefined> {
    const next = this.#tail.then(() => this.#begin(message, draftKey, admit));
    this.#tail = next.then(() => true, () => false);
    return next;
  }

  async #begin(message: SentMessage, draftKey: string, admit: (sending: SentMessage) => void): Promise<SentMessage | undefined> {
    const destination = this.destination;
    const key = messageKey(destination, message.messageId);
    await draftWritten(draftKey);
    const entry = await items<Entry | undefined>("readwrite", store => {
      const first = store.get(range(line(destination)));
      let confirmed: IDBRequest | undefined;
      first.onsuccess = () => {
        if (first.result) return;
        const sending: SentMessage = { ...message, fate: { kind: "sending" }, postedAtUnixMilliseconds: Date.now() };
        releaseSubmitted(store, draftKey, message);
        store.add({ destination, message: saved(sending), revision: 1 }, key);
        store.put(message.messageId, position(destination, sending));
        confirmed = store.get(key);
      };
      return () => confirmed?.result;
    });
    if (!entry) return;
    this.#seen.set(message.messageId, { revision: entry.revision, message: entry.message });
    channel?.postMessage({ scope: nameOf("message"), destination, ids: [message.messageId] });
    admit(entry.message);
    return entry.message;
  }

  async current(id: string): Promise<Entry | undefined> {
    await this.#tail;
    return read(messageKey(this.destination, id));
  }

  takeForEdit(message: SentMessage, draftKey: string, words: string, files: PendingAttachment[], remove: () => void): Promise<boolean> {
    const id = message.messageId;
    const next = this.#tail.then(async () => {
      const draft = await prepareEdit(draftKey, words, files);
      if (!draft) return false;
      const key = messageKey(this.destination, id);
      const taken = await items("readwrite", store => {
        const request = store.get(key);
        let moved = false;
        request.onsuccess = () => {
          const entry = request.result as Entry | undefined;
          if (!entry || entry.revision !== this.revision(id) || entry.message.fate.kind !== message.fate.kind ||
            !["waiting", "refused"].includes(entry.message.fate.kind) || !draft.empty()) return;
          store.put(draft.value, draft.key);
          store.delete(position(this.destination, entry.message));
          store.delete(key);
          moved = true;
        };
        return () => moved;
      });
      if (!taken) return false;
      this.forget(id);
      remove();
      draft.publish();
      channel?.postMessage({ scope: nameOf("message"), destination: this.destination, ids: [id] });
      return true;
    });
    this.#tail = next.catch(() => false);
    return next;
  }

  forget(id: string): void { this.#seen.delete(id); }
  revision(id: string): number | undefined { return this.#seen.get(id)?.revision; }

  save(messages: () => SentMessage[], admit?: { message: SentMessage; draftKey: string; publish(): void }, filesChanged?: ReadonlySet<string>): Promise<boolean> {
    const next = this.#tail.then(async () => {
      if (admit) await draftWritten(admit.draftKey);
      const current = new Map(messages().map(message => [message.messageId, message]));
      const dirty = [...new Set([...current.keys(), ...this.#seen.keys()])].filter(id => {
        const message = current.get(id);
        return message !== this.#seen.get(id)?.message || filesChanged?.has(id);
      });
      if (!dirty.length) return !admit;
      const changes = dirty.map(id => ({ id, message: current.get(id), previous: this.#seen.get(id) }));
      const stale: string[] = [], atHome: string[] = [];
      await items("readwrite", store => {
        for (const { id, message, previous } of changes) {
          const key = messageKey(this.destination, id);
          const request = store.get(key);
          request.onsuccess = () => {
            const found = request.result as Entry | undefined;
            if (found?.revision !== previous?.revision) { stale.push(id); return; }
            if (found) {
              store.delete(position(this.destination, found.message));
              // A ready token travels with the message. Once home has it the browser
              // no longer needs the upload bytes, even if the answer precedes the row.
              if (!message || ["held", "accepted"].includes(message.fate.kind)) {
                for (const file of messageUploads(found.message))
                  if (file.phase === "ready") { store.delete(nameOf("file", identity(file))); atHome.push(identity(file)); }
              }
            }
            if (!message) { store.delete(key); return; }
            const entry = { destination: this.destination, revision: (previous?.revision ?? 0) + 1, message: saved(message) };
            if (admit && message === admit.message) releaseSubmitted(store, admit.draftKey, message);
            store.put(entry, key);
            if (holdsTheLine(message)) store.put(id, position(this.destination, message));
          };
        }
        return () => undefined;
      });
      atHome.forEach(letGoOfSentFile);
      const written: string[] = [];
      for (const { id, message, previous } of changes) {
        if (stale.includes(id)) continue;
        if (message) this.#seen.set(id, { revision: (previous?.revision ?? 0) + 1, message });
        else this.forget(id);
        written.push(id);
      }
      if (written.length) channel?.postMessage({ scope: nameOf("message"), destination: this.destination, ids: written });
      if (stale.length) this.changed(stale);
      if (admit && written.includes(admit.message.messageId)) {
        admit.publish();
        return true;
      }
      return !stale.length;
    }).catch(() => false);
    this.#tail = next;
    return next;
  }
}
