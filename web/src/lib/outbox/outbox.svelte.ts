import { isRemovedHere } from "../deviceRemoval";
import { afterFailure, retryDelay } from "../review/sendFailure";
import { createSender, SEND_LIMIT_MS, type Connection } from "./sender";

// The outbox holds work on this device until the server has it. Each entry belongs to one server
// and one target. It is in local storage before it goes, which a reload, an update and a restart
// of the Mac app all keep, so none of them has to copy it. The removal of this device clears it.
// `Outbox` holds work that is safe to repeat. `countedOutbox.ts` holds work that must count once.

export type Entries<Entry> = Record<string, Entry>;

/** What the outbox must know of one kind of work. */
export interface OutboxKind<Entry extends { at: number }> {
  /** Every storage name of this kind starts with it. The server's lasting name and the target follow. */
  prefix: string;
  /** Names of older builds. Their entries are taken over, whatever server name they have. */
  olderPrefix?: string;
  read(saved: string | null): Entries<Entry>;
  write(entries: Entries<Entry>): string;
  /** Two entries of one target become one, in either order. */
  merge(held: Entry, next: Entry): Entry;
  /** The entries that stay when there are too many. */
  limit(entries: Entries<Entry>): Entries<Entry>;
  /** The most entries that go in one request. */
  together: number;
  /** A repeat must be safe: an entry goes again when no answer came. */
  send(entries: Entry[], options: { signal: AbortSignal; limitMs: number; keptInOutbox: true }): Promise<unknown>;
  /** The place in the request of the one entry that our server refused, or null. */
  refused(error: unknown): number | null;
}

const ABANDONED_MS = 30 * 24 * 60 * 60 * 1000;
const NONE = Object.freeze({});

export class Outbox<Entry extends { at: number }> {
  readonly #kind: OutboxKind<Entry>;
  readonly #sender;
  /** The server that this page talks to. Only its entries go. */
  #server: string | null = null;
  #waiting = new Map<string, Entries<Entry>>();
  #accepted = new Map<string, Entries<Entry>>();
  /** When the server accepted each entry, by storage name. */
  #acceptedAt = new Map<string, number>();
  /** Failures on this connection. The ones before it say nothing about it. */
  #failures = new Map<string, number>();
  #failuresOf: Connection | null = null;
  #version = $state(0);

  constructor(kind: OutboxKind<Entry>) {
    this.#kind = kind;
    this.#sender = createSender<void>({
      waiting: () => this.#server === null ? [] : Object.keys(this.#open(this.#server)),
      together: kind.together,
      send: (targets, connection) => this.#send(this.#server!, targets, connection),
    });
  }

  /** The app calls this when it opens. */
  start(): () => void {
    const heard = (event: StorageEvent) => this.#fromOtherTab(event);
    window.addEventListener("storage", heard);
    const stop = this.#sender.start();
    return () => { stop(); window.removeEventListener("storage", heard); };
  }

  /** Name the server that this page talks to, and send what waits for it. The name must outlast a restart. */
  sendTo(server: string): void {
    if (server === this.#server) return;
    this.#server = server;
    // The first screen shows before the saved entries are read.
    setTimeout(() => this.#sender.sendWaiting());
  }

  add(server: string, target: string, entry: Entry): void {
    if (isRemovedHere()) return;
    const entries = this.#open(server);
    let next = entries[target] ? this.#kind.merge(entries[target], entry) : entry;
    try { next = this.#save(server, target, next); }
    catch { /* Storage is blocked or full. The entry lasts for this visit. */ }
    this.#show(server, { ...entries, [target]: next });
    // Before the sidebar names the server, the older entries go with this one.
    if (this.#server === null) {
      this.#server = server;
      this.#sender.sendWaiting();
    } else this.#sender.send([target]);
  }

  /** What the server does not have yet. */
  waiting(server: string | null): Entries<Entry> {
    void this.#version;
    return server === null ? NONE : this.#open(server);
  }

  /** What waits, and what the server accepted but the screen does not show yet. */
  unseen(server: string | null): Entries<Entry> {
    const waiting = this.waiting(server);
    const accepted = server === null ? undefined : this.#accepted.get(server);
    return accepted ? this.#merged(accepted, waiting) : waiting;
  }

  /** The server has this from another request, and the screen does not show it yet. */
  accept(server: string, target: string, entry: Entry): void {
    this.#accept(server, { [target]: entry });
    this.#version += 1;
  }

  #accept(server: string, entries: Entries<Entry>): void {
    this.#accepted.set(server, this.#merged(this.#accepted.get(server) ?? NONE, entries));
    for (const target of Object.keys(entries)) this.#acceptedAt.set(this.#name(server, target), Date.now());
  }

  /** Forget the accepted entries that the screen shows now. */
  settle(server: string, shown: (entry: Entry, acceptedAt: number) => boolean): void {
    const accepted = Object.entries(this.#accepted.get(server) ?? NONE) as [string, Entry][];
    const left = accepted.filter(([target, entry]) => !shown(entry, this.#acceptedAt.get(this.#name(server, target))!));
    if (left.length === accepted.length) return;
    for (const [target] of accepted)
      if (!left.some(([kept]) => kept === target)) this.#acceptedAt.delete(this.#name(server, target));
    if (left.length) this.#accepted.set(server, Object.fromEntries(left));
    else this.#accepted.delete(server);
    this.#version += 1;
  }

  async #send(server: string, targets: string[], connection: Connection): Promise<void> {
    const { signal } = connection;
    if (this.#failuresOf !== connection) { this.#failuresOf = connection; this.#failures.clear(); }
    const entries = this.#open(server);
    const sent = targets.flatMap(target => entries[target] ? [[target, entries[target]] as const] : []);
    if (!sent.length) return;
    try {
      await this.#kind.send(sent.map(([, entry]) => entry), { signal, limitMs: SEND_LIMIT_MS, keptInOutbox: true });
    } catch (error) {
      const refused = sent[this.#kind.refused(error) ?? -1];
      if (refused) {
        this.#forget(server, [refused]);
        this.#sender.sendAfter(sent.filter(entry => entry !== refused).map(([target]) => target), 0);
        return;
      }
      // Nothing else ends an entry, however often it fails. The next connection sends it at once.
      if (signal.aborted || afterFailure(error, 0).do === "hold") return;
      // Each failure counts, also a request with no answer, so the wait grows to its limit.
      const failures = 1 + Math.max(...sent.map(([target]) => this.#failures.get(target) ?? 0));
      for (const [target] of sent) this.#failures.set(target, failures);
      this.#sender.sendAfter(sent.map(([target]) => target), retryDelay(failures));
      return;
    }
    this.#accept(server, Object.fromEntries(sent));
    this.#forget(server, sent);
  }

  /** An entry that changed while its request was on the way stays, and goes at once. */
  #forget(server: string, sent: (readonly [string, Entry])[]): void {
    const left = { ...this.#open(server) };
    const changed: string[] = [];
    for (const [target, entry] of sent) {
      this.#failures.delete(target);
      this.#unsave(server, target, entry);
      if (left[target] && this.#text(target, left[target]) !== this.#text(target, entry)) changed.push(target);
      else delete left[target];
    }
    this.#show(server, left);
    if (changed.length) this.#sender.sendAfter(changed, 0);
  }

  #merged(held: Entries<Entry>, next: Entries<Entry>): Entries<Entry> {
    const merged = { ...held };
    for (const [target, entry] of Object.entries(next))
      merged[target] = merged[target] ? this.#kind.merge(merged[target], entry) : entry;
    return merged;
  }

  #show(server: string, entries: Entries<Entry>): void {
    this.#waiting.set(server, this.#limited(server, entries));
    this.#version += 1;
  }

  #limited(server: string, entries: Entries<Entry>): Entries<Entry> {
    const next = this.#kind.limit(entries);
    if (next !== entries)
      for (const [target, entry] of Object.entries(entries)) if (!next[target]) this.#unsave(server, target, entry);
    return next;
  }

  // A tab can write before it hears about another tab's entry, so each target has its own name.
  #name(server: string, target = ""): string {
    return `${this.#kind.prefix}${encodeURIComponent(server)}:${target}`;
  }

  #text(target: string, entry: Entry): string { return this.#kind.write({ [target]: entry }); }

  #save(server: string, target: string, entry: Entry): Entry {
    const name = this.#name(server, target);
    const held = this.#kind.read(window.localStorage.getItem(name))[target];
    const next = held ? this.#kind.merge(held, entry) : entry;
    window.localStorage.setItem(name, this.#text(target, next));
    return next;
  }

  /** Another tab can advance a target while our request is on the way. */
  #unsave(server: string, target: string, entry: Entry): void {
    try {
      const name = this.#name(server, target);
      if (window.localStorage.getItem(name) === this.#text(target, entry)) window.localStorage.removeItem(name);
    } catch { /* Storage is blocked. */ }
  }

  #fromOtherTab(event: StorageEvent): void {
    for (const server of this.#waiting.keys()) {
      if (event.key === null) { this.#show(server, this.#load(server)); continue; }
      const start = this.#name(server);
      if (!event.key.startsWith(start)) continue;
      const target = event.key.slice(start.length);
      try {
        // Read the latest value, as another write can precede delivery of this event.
        const entry = this.#kind.read(window.localStorage.getItem(event.key))[target];
        const { [target]: _, ...others } = this.#waiting.get(server)!;
        this.#show(server, entry ? { ...others, [target]: entry } : others);
        // The other tab sends it, but it can close first.
        if (entry && server === this.#server) this.#sender.sendAfter([target], retryDelay(0));
      } catch { /* Storage is blocked. */ }
    }
  }

  #open(server: string): Entries<Entry> {
    let entries = this.#waiting.get(server);
    if (!entries) this.#waiting.set(server, entries = this.#load(server));
    return entries;
  }

  #load(server: string): Entries<Entry> {
    const { prefix, olderPrefix, read, merge } = this.#kind;
    const entries: Entries<Entry> = {};
    try {
      const storage = window.localStorage;
      const names = Array.from({ length: storage.length }, (_, index) => storage.key(index)!);
      const start = this.#name(server);
      const others = new Map<string, { newest: number; names: string[] }>();
      for (const name of names) {
        if (!name.startsWith(prefix)) continue;
        const saved = read(storage.getItem(name));
        if (name.startsWith(start)) {
          const target = name.slice(start.length);
          if (saved[target]) entries[target] = saved[target];
          continue;
        }
        const other = name.slice(prefix.length).split(":", 1)[0]!;
        const group = others.get(other) ?? { newest: 0, names: [] };
        group.names.push(name);
        group.newest = Math.max(group.newest, ...Object.values(saved).map(entry => entry.at));
        others.set(other, group);
      }
      for (const { newest, names } of others.values())
        if (Date.now() - newest > ABANDONED_MS) for (const name of names) storage.removeItem(name);
      for (const name of names) {
        if (olderPrefix === undefined || !name.startsWith(olderPrefix)) continue;
        for (const [target, entry] of Object.entries(read(storage.getItem(name)))) {
          entries[target] = entries[target] ? merge(entries[target], entry) : entry;
          this.#save(server, target, entry);
        }
        storage.removeItem(name);
      }
    } catch { /* Storage is blocked or full. What was read so far still goes. */ }
    return this.#limited(server, entries);
  }
}
