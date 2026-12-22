import { get, writable, type Readable, type Writable } from "svelte/store";
import { PlannerFetchError } from "../api";
import { isRemovedHere } from "../deviceRemoval";
import { refreshScreen } from "../resourceVersions/refresh";
import { afterFailure, retryDelay } from "../review/sendFailure";
import { createSender, SEND_LIMIT_MS, type Connection } from "./sender";

// The outbox for work that must count once: a decision. `Outbox` merges two
// entries of one target and repeats freely. Here an entry keeps one operation ID, one window sends it
// at a time, and it comes back with a reason if it did not count. Storage is the only truth, because
// another window can settle an entry at any moment. An entry stays under the name that it has: an open
// window of an older build sees only its own names, and frees its card when the entry is not there.

export interface CountedEntry {
  operationId: string;
  /** When the last send started. Null means that none did, so Undo is still exact. An entry from
   *  an older version has no such field: it counts as sent. */
  lastTryAt?: number | null;
  /** How many answers were errors of the server. */
  serverErrors?: number;
  /** The server wants an update or a sign-in first, so no timer runs until the next connection. */
  held?: boolean;
}
export type Reason = { code: string; message: string };
/** Work that did not count. It waits, with its reason, until the owner acts again. */
export type Returned<Entry> = Entry & { reason: Reason };
export type Outcome = "went_through" | "came_back" | "waiting";

export interface CountedKind<Entry extends CountedEntry> {
  /** Every storage name starts with one of these. The server's lasting name and the target follow. */
  prefix: string;
  returnedPrefix: string;
  /** Names of older builds, which hold no server name. */
  older?: { prefix: string; returnedPrefix: string };
  /** One lock per target, for all windows of this origin. */
  lockPrefix: string;
  /** Throws for an entry that cannot be read. That one stays where it is. */
  read(saved: string, target: string): Entry;
  /** The same work, pressed again. */
  same(held: Entry, next: Entry): boolean;
  /** The words for work that is not saved. */
  says: { alreadyWaits: string; noStorage: string; noLocks: string };
  /** With no answer after this long, a press ends and the work waits. */
  answerMs: number;
  /** Ask for the receipt first, then send the same bytes under the same ID. The reason if the server refused. */
  exchange(entry: Entry, options: { signal: AbortSignal; limitMs: number; keptInOutbox: true }): Promise<Reason | null>;
  /** The reason for a failure that has its own words. */
  reason?(error: unknown): Reason | null;
}

type Found<Entry> = { name: string; target: string; entry: Entry; place: "server" | "unnamed" | "older" };
const PLACES = ["server", "unnamed", "older"];

export class CountedOutbox<Entry extends CountedEntry> {
  readonly #kind: CountedKind<Entry>;
  readonly #sender;
  /** The server that this page talks to. Work saved before the page knows it has no server name. */
  #server: string | null = null;
  readonly #waiting = writable<Entry[]>([]);
  readonly #returned = writable<Returned<Entry>[]>([]);
  readonly #accepted = writable<ReadonlySet<string>>(new Set());
  /** Pressed just now. No screen says that it waits until the press had its answer. */
  readonly #answering = new Set<string>();
  /** The ones that this page saw count. An entry that is gone proves nothing: another window can take it. */
  readonly #counted = new Set<string>();
  /** Settled, until the screens show what the server made of it. */
  readonly #settling = new Map<string, Entry>();

  /** What waits for the server. Each one leaves the list once the screens caught up. */
  readonly waiting: Readable<Entry[]> = { subscribe: this.#waiting.subscribe };
  /** What did not count, with the reason. */
  readonly returned: Readable<Returned<Entry>[]> = { subscribe: this.#returned.subscribe };
  /** What the server accepted, until Review's queue shows it. */
  readonly accepted: Readable<ReadonlySet<string>> = { subscribe: this.#accepted.subscribe };

  constructor(kind: CountedKind<Entry>) {
    this.#kind = kind;
    this.#sender = createSender<Outcome>({
      waiting: () => this.#waitingNow().map(({ target }) => target),
      together: 1,
      send: async ([target], connection) => {
        try { return await this.#locked(target!, () => this.#send(target!, connection)); }
        catch {
          // Storage is full, so nothing was sent. It can have room again.
          if (!connection.signal.aborted) this.#sender.sendAfter([target!], retryDelay(1));
          return "waiting";
        }
      },
    });
  }

  /** Send what waits, now and each time the connection returns. The app calls this when it opens. */
  start(): () => void {
    const { prefix, returnedPrefix, older, answerMs } = this.#kind;
    const names = [prefix, returnedPrefix, ...(older ? [older.prefix, older.returnedPrefix] : [])];
    const fromOtherTab = ({ key }: StorageEvent) => {
      if (key !== null && !names.some(name => key.startsWith(name))) return;
      // The other tab waits this long for its own answer, so an ordinary press shows nothing here.
      setTimeout(() => this.#publish(), answerMs);
      // It can also close in the middle of its send. This one then takes the lock and goes on.
      this.#sender.sendWaiting();
    };
    this.#publish();
    window.addEventListener("storage", fromOtherTab);
    const stop = this.#sender.start();
    return () => { stop(); window.removeEventListener("storage", fromOtherTab); };
  }

  /** Name the server that this page talks to. The name must outlast a restart. */
  sendTo(server: string): void {
    if (server === this.#server) return;
    this.#server = server;
    this.#publish();
    this.#sender.sendWaiting();
  }

  /**
   * Save the work, then send it. This ends with its outcome, or with "waiting" when the connection
   * is down, a send failed, or no answer came in time. It throws only if nothing was saved.
   */
  async submit(target: string, next: Entry, saved: () => void): Promise<Outcome> {
    let outcome: Outcome = "waiting";
    this.#answering.add(target);
    try {
      await this.#locked(target, async () => {
        const held = this.#first(target);
        if (held) {
          if (this.#kind.same(held.entry, next)) return;
          throw new Error(this.#kind.says.alreadyWaits);
        }
        this.#write(`${this.#kind.prefix}${encodeURIComponent(this.#server ?? "")}:${target}`, { ...next, lastTryAt: null, serverErrors: 0 });
        saved();
        this.#publish();
      });
      const sending = this.#sender.sendLine(target);
      if (sending) outcome = await Promise.race([sending,
        new Promise<Outcome>(resolve => setTimeout(() => resolve("waiting"), this.#kind.answerMs))]);
      return outcome;
    } finally {
      // The card moves on first, then the screens hear what became of the work.
      if (this.#answering.delete(target)) setTimeout(() => {
        if (outcome === "went_through") this.#accept(target);
        this.#publish();
      });
    }
  }

  /** Take back work that no send started for. Null when it is too late: it goes. */
  undo(target: string): Promise<Entry | null> {
    return this.#locked(target, async held => {
      const saved = held ? this.#first(target) : null;
      if (!saved || saved.entry.lastTryAt !== null) return null;
      window.localStorage.removeItem(saved.name);
      this.#publish();
      return saved.entry;
    }, true);
  }

  counted(operationId: string): boolean { return this.#counted.has(operationId); }

  forget(gone: (entry: Returned<Entry>) => boolean): void {
    const leaving = this.#find<Returned<Entry>>(true).filter(({ entry }) => gone(entry));
    if (!leaving.length) return;
    for (const { name } of leaving) window.localStorage.removeItem(name);
    this.#publish();
  }

  /** Give returned work another reason. */
  explain(target: string, reason: Reason): void {
    for (const { name, entry } of this.#find<Returned<Entry>>(true, target)) this.#write(name, { ...entry, reason });
    this.#publish();
  }

  #accept(target: string): void { this.#accepted.update(targets => new Set([...targets, target])); }

  /** Forget the accepted work that Review's queue does not hold any more. */
  settle(held: (target: string) => boolean): void {
    const targets = get(this.#accepted), left = [...targets].filter(held);
    if (left.length < targets.size) this.#accepted.set(new Set(left));
  }

  async #send(target: string, { since, signal }: Connection): Promise<Outcome> {
    const saved = this.#first(target);
    // Another tab settled it.
    if (!saved) return this.#find(true, target).length ? "came_back" : "went_through";
    // Only the server in its name gets it.
    if (saved.place === "server" && this.#server === null) return "waiting";
    if (signal.aborted) return "waiting";
    const { name, entry } = saved;
    const errors = entry.serverErrors ?? 0;
    // A failure before this connection says nothing about it. One after it, also in another tab, waits.
    if (entry.lastTryAt && entry.lastTryAt >= since) {
      if (entry.held) return "waiting";
      const left = entry.lastTryAt + retryDelay(errors) - Date.now();
      if (left > 0) { this.#sender.sendAfter([target], left); return "waiting"; }
    }
    const trying = { ...entry, lastTryAt: Date.now(), held: false };
    this.#write(name, trying);
    this.#publish();
    try {
      const refused = await this.#kind.exchange(entry, { signal, limitMs: SEND_LIMIT_MS, keptInOutbox: true });
      if (refused) return this.#giveBack(saved, trying, refused);
    } catch (error) {
      const next = afterFailure(error, errors);
      if (next.do === "give_back") return this.#giveBack(saved, trying, this.#reasonOf(error));
      if (next.do === "hold") { this.#write(name, { ...trying, held: true }); this.#publish(); }
      else {
        this.#write(name, { ...trying, serverErrors: next.serverErrors });
        if (!signal.aborted) this.#sender.sendAfter([target], retryDelay(next.serverErrors));
      }
      return "waiting";
    }
    this.#counted.add(entry.operationId);
    window.localStorage.removeItem(name);
    if (!this.#answering.has(target)) {
      this.#accept(target);
      // The work is settled when the server answers. The screens catch up after it.
      this.#settling.set(target, trying);
    }
    this.#publish();
    void refreshScreen().catch(() => {}).finally(() => { if (this.#settling.delete(target)) this.#publish(); });
    this.#sendOther(target);
    return "went_through";
  }

  #giveBack({ name, target, place }: Found<Entry>, entry: Entry, { code, message }: Reason): Outcome {
    // Two builds can each have an entry of one target, so each comes back beside its own name.
    const { prefix, returnedPrefix, older } = this.#kind;
    const returned = place === "older" ? older!.returnedPrefix + target : returnedPrefix + name.slice(prefix.length);
    // Written before the waiting copy goes, so a crash between the two loses nothing.
    this.#write(returned, { ...entry, reason: { code, message } } as Entry);
    window.localStorage.removeItem(name);
    this.#publish();
    void refreshScreen();
    this.#sendOther(target);
    return "came_back";
  }

  /** An older build, opened again after this one, can have saved its own work for the same target. */
  #sendOther(target: string): void {
    if (this.#waitingNow().some(found => found.target === target)) this.#sender.sendAfter([target], 0);
  }

  #reasonOf(error: unknown): Reason {
    const own = this.#kind.reason?.(error);
    if (own) return own;
    return error instanceof PlannerFetchError && error.isPlannerError && (error.status ?? 500) < 500
      ? { code: error.code, message: error.message }
      : { code: "server_errors", message: "Regular Staff couldn't save it. Try again." };
  }

  async #locked<T>(target: string, action: (held: boolean) => Promise<T>, ifAvailable = false): Promise<T> {
    if (!navigator.locks) throw new Error(this.#kind.says.noLocks);
    return navigator.locks.request(this.#kind.lockPrefix + target, { ifAvailable }, lock => action(lock !== null));
  }

  #publish(): void {
    const saved = this.#waitingNow().filter(({ target }) => !this.#answering.has(target)).map(({ entry }) => entry);
    show(this.#waiting, [...this.#settling.values(), ...saved]);
    show(this.#returned, this.#find<Returned<Entry>>(true).map(({ entry }) => entry));
  }

  /** The entry of a target that goes first. */
  #first(target: string): Found<Entry> | undefined { return this.#find<Entry>(false, target)[0]; }

  /** The one write to storage. A browser that the owner removed erased it, and nothing comes back. */
  #write(name: string, entry: Entry): void {
    if (isRemovedHere()) throw new Error(this.#kind.says.noStorage);
    try { window.localStorage.setItem(name, JSON.stringify(entry)); }
    catch { throw new Error(this.#kind.says.noStorage); }
  }

  /** One entry for each target. Another one goes after it. */
  #waitingNow(): Found<Entry>[] {
    const targets = new Set<string>();
    return this.#find<Entry>(false).filter(({ target }) => !targets.has(target) && targets.add(target));
  }

  /**
   * The saved entries for this server, or for any server while this one has no name yet. An entry
   * that cannot be read stops no other. Alone, it stops new work for its own target.
   */
  #find<Kept extends Entry>(returned: boolean, only?: string): Found<Kept>[] {
    const { prefix, returnedPrefix, older } = this.#kind;
    const start = returned ? returnedPrefix : prefix;
    const olderStart = returned ? older?.returnedPrefix : older?.prefix;
    const found: Found<Kept>[] = [];
    let unreadable = false;
    try {
      for (let index = 0; index < window.localStorage.length; index++) {
        const name = window.localStorage.key(index)!;
        let place: Found<Kept>["place"], target: string;
        if (name.startsWith(start)) {
          const end = name.indexOf(":", start.length);
          const server = decodeURIComponent(name.slice(start.length, end));
          if (server && this.#server !== null && server !== this.#server) continue;
          place = server ? "server" : "unnamed";
          target = name.slice(end + 1);
        } else if (olderStart !== undefined && name.startsWith(olderStart)) {
          place = "older";
          target = name.slice(olderStart.length);
        } else continue;
        if (only !== undefined && target !== only) continue;
        try { found.push({ name, target, place, entry: this.#kind.read(window.localStorage.getItem(name)!, target) as Kept }); }
        catch { unreadable = true; }
      }
    } catch { unreadable = true; }
    if (only !== undefined && unreadable && !found.length) throw new Error(this.#kind.says.noStorage);
    return found.sort((a, b) => PLACES.indexOf(a.place) - PLACES.indexOf(b.place));
  }
}

/** An ordinary press changes neither list, so no screen draws anything for it. */
function show<T>(store: Writable<T[]>, next: T[]): void {
  if (JSON.stringify(get(store)) !== JSON.stringify(next)) store.set(next);
}
