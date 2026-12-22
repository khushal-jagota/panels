import { get, writable, type Readable, type Writable } from "svelte/store";
import { PlannerFetchError } from "../api";
import { isRemovedHere } from "../deviceRemoval";
import { refreshScreen } from "../resourceVersions/refresh";
import { afterFailure, retryDelay } from "../review/sendFailure";
import { createSender, SEND_LIMIT_MS, type Connection } from "./sender";

// The outbox for work that must count once: a decision, an answer to a question. `Outbox` merges two
// entries of one target and repeats freely. Here an entry keeps one operation ID, one window sends it
// at a time, and it comes back with a reason if it did not count. Storage is the only truth, because
// another window can settle an entry at any moment.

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
export type Outcome<Answer> =
  /** The answer is null when another window got it. */
  | { is: "counted"; answer: Answer | null }
  | { is: "came_back"; reason: Reason }
  | { is: "waiting" };

export interface CountedKind<Entry extends CountedEntry, Answer> {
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
  /** Ask for the receipt first, unless no send started. Then send the same bytes under the same ID. */
  exchange(entry: Entry, options: { signal: AbortSignal; limitMs: number; keptInOutbox: true }): Promise<{ answer: Answer } | { refused: Reason }>;
  /** The reason for a failure that has its own words. */
  reason?(error: unknown): Reason | null;
  /** What Review hides from the server's yes until its queue shows it. */
  hides(entry: Entry, answer: Answer): string | null;
}

type Found<Entry> = { name: string; target: string; entry: Entry; place: "server" | "unnamed" | "older" };
const PLACES = ["server", "unnamed", "older"];

export class CountedOutbox<Entry extends CountedEntry, Answer> {
  readonly #kind: CountedKind<Entry, Answer>;
  readonly #sender;
  /** The server that this page talks to. Work saved before the page knows it gets the name later. */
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

  constructor(kind: CountedKind<Entry, Answer>) {
    this.#kind = kind;
    this.#sender = createSender<Outcome<Answer>>({
      // Only the named server gets work that has a server name.
      waiting: () => this.#each<Entry>(false).filter(({ place }) => place !== "server" || this.#server !== null).map(({ target }) => target),
      together: 1,
      send: async ([target], connection) => {
        try { return await this.#locked(target!, () => this.#send(target!, connection)); }
        catch {
          // Storage is full, so nothing was sent. It can have room again.
          if (!connection.signal.aborted) this.#sender.sendAfter([target!], retryDelay(1));
          return { is: "waiting" };
        }
      },
    });
  }

  /** Send what waits, now and each time the connection returns. The app calls this when it opens. */
  start(answerMs: number): () => void {
    const { prefix, returnedPrefix, older } = this.#kind;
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
    try {
      for (const { name, target, entry, place } of this.#each<Returned<Entry>>(true))
        if (place !== "server") this.#move(name, this.#name(true, target), entry);
    } catch { /* Storage is full. They stay under their old names, and still show. */ }
    this.#publish();
    this.#sender.sendWaiting();
  }

  /**
   * Save the work, then send it. This ends with its outcome, or with "waiting" when the connection
   * is down, a send failed, or no answer came within `answerMs`. It throws only if nothing was saved.
   */
  async submit(target: string, next: Entry, { saved, answerMs }: { saved?: () => void; answerMs?: number } = {}): Promise<Outcome<Answer>> {
    this.#answering.add(target);
    try {
      await this.#locked(target, async () => {
        const held = this.#take(target);
        if (held) {
          if (this.#kind.same(held.entry, next)) return;
          throw new Error(this.#kind.says.alreadyWaits);
        }
        this.#write(this.#name(false, target), { ...next, lastTryAt: null, serverErrors: 0 });
        this.forget(entry => entry.target === target);
        saved?.();
        this.#publish();
      });
      const sending = this.#sender.sendLine(target);
      if (!sending) return { is: "waiting" };
      if (answerMs === undefined) return await sending;
      return await Promise.race([sending,
        new Promise<Outcome<Answer>>(resolve => setTimeout(() => resolve({ is: "waiting" }), answerMs))]);
    } finally {
      // The card moves on first, then the screens hear that the work waits.
      if (this.#answering.delete(target)) setTimeout(() => this.#publish());
    }
  }

  /** Take back work that no send started for. Null when it is too late: it goes. */
  undo(target: string): Promise<Entry | null> {
    return this.#locked(target, async held => {
      const saved = held ? this.#take(target) : null;
      if (!saved || saved.entry.lastTryAt !== null) return null;
      window.localStorage.removeItem(saved.name);
      this.#publish();
      return saved.entry;
    }, true);
  }

  counted(operationId: string): boolean { return this.#counted.has(operationId); }

  forget(gone: (found: { target: string; entry: Returned<Entry> }) => boolean): void {
    const leaving = this.#find<Returned<Entry>>(true).filter(gone);
    if (!leaving.length) return;
    for (const { name } of leaving) window.localStorage.removeItem(name);
    this.#publish();
  }

  /** Give returned work another reason. */
  explain(target: string, reason: Reason): void {
    for (const { name, entry } of this.#find<Returned<Entry>>(true, target)) this.#write(name, { ...entry, reason });
    this.#publish();
  }

  /** Hide this in Review until its queue shows it. A press does so itself, as its card leaves in its own time. */
  accept(key: string): void { this.#accepted.update(keys => new Set([...keys, key])); }

  /** Forget the accepted work that Review's queue does not hold any more. */
  settle(held: (key: string) => boolean): void {
    const keys = get(this.#accepted), left = [...keys].filter(held);
    if (left.length < keys.size) this.#accepted.set(new Set(left));
  }

  async #send(target: string, { since, signal }: Connection): Promise<Outcome<Answer>> {
    const saved = this.#take(target);
    // Another tab settled it.
    if (!saved) {
      const returned = this.#find<Returned<Entry>>(true, target)[0];
      return returned ? { is: "came_back", reason: returned.entry.reason } : { is: "counted", answer: null };
    }
    if (signal.aborted) return { is: "waiting" };
    const { name, entry } = saved;
    const errors = entry.serverErrors ?? 0;
    // A failure before this connection says nothing about it. One after it, also in another tab, waits.
    if (entry.lastTryAt && entry.lastTryAt >= since) {
      if (entry.held) return { is: "waiting" };
      const left = entry.lastTryAt + retryDelay(errors) - Date.now();
      if (left > 0) { this.#sender.sendAfter([target], left); return { is: "waiting" }; }
    }
    const trying = { ...entry, lastTryAt: Date.now(), held: false };
    this.#write(name, trying);
    this.#publish();
    let answer: Answer;
    try {
      const result = await this.#kind.exchange(entry, { signal, limitMs: SEND_LIMIT_MS, keptInOutbox: true });
      if ("refused" in result) return this.#giveBack(name, target, trying, result.refused);
      answer = result.answer;
    } catch (error) {
      const next = afterFailure(error, errors);
      if (next.do === "give_back") return this.#giveBack(name, target, trying, this.#reasonOf(error));
      if (next.do === "hold") { this.#write(name, { ...trying, held: true }); this.#publish(); }
      else {
        this.#write(name, { ...trying, serverErrors: next.serverErrors });
        if (!signal.aborted) this.#sender.sendAfter([target], retryDelay(next.serverErrors));
      }
      return { is: "waiting" };
    }
    this.#counted.add(entry.operationId);
    window.localStorage.removeItem(name);
    if (!this.#answering.has(target)) {
      const hidden = this.#kind.hides(entry, answer);
      if (hidden !== null) this.accept(hidden);
      // The work is settled when the server answers. The screens catch up after it.
      this.#settling.set(target, trying);
    }
    this.#publish();
    void refreshScreen().catch(() => {}).finally(() => { if (this.#settling.delete(target)) this.#publish(); });
    this.#sendOther(target);
    return { is: "counted", answer };
  }

  #giveBack(name: string, target: string, entry: Entry, { code, message }: Reason): Outcome<Answer> {
    const reason = { code, message };
    // Written before the waiting copy goes, so a crash between the two loses nothing.
    this.#write(this.#name(true, target), { ...entry, reason });
    window.localStorage.removeItem(name);
    this.#publish();
    void refreshScreen();
    this.#sendOther(target);
    return { is: "came_back", reason };
  }

  /** An older build, opened again after this one, can have saved its own work for the same target. */
  #sendOther(target: string): void {
    if (this.#find(false, target).length) this.#sender.sendAfter([target], 0);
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
    const saved = this.#each<Entry>(false).filter(({ target }) => !this.#answering.has(target)).map(({ entry }) => entry);
    show(this.#waiting, [...this.#settling.values(), ...saved]);
    show(this.#returned, this.#each<Returned<Entry>>(true).map(({ entry }) => entry));
  }

  #name(returned: boolean, target: string): string {
    return `${returned ? this.#kind.returnedPrefix : this.#kind.prefix}${encodeURIComponent(this.#server ?? "")}:${target}`;
  }

  /** The entry of a target, under the name of this server. Only the holder of its lock takes it. */
  #take(target: string): { name: string; entry: Entry } | null {
    const [first, ...others] = this.#find<Entry>(false, target);
    if (!first) return null;
    // Before the server has a name, an entry stays where it is.
    const name = this.#server === null ? first.name : this.#name(false, target);
    if (name !== first.name) this.#move(first.name, name, first.entry);
    // A crash in the middle of a move leaves two copies of one operation.
    for (const other of others) if (other.entry.operationId === first.entry.operationId) window.localStorage.removeItem(other.name);
    return { name, entry: first.entry };
  }

  #move(from: string, to: string, entry: Entry): void {
    this.#write(to, entry);
    window.localStorage.removeItem(from);
  }

  /** The one write to storage. A browser that the owner removed erased it, and nothing comes back. */
  #write(name: string, entry: Entry): void {
    if (isRemovedHere()) throw new Error(this.#kind.says.noStorage);
    try { window.localStorage.setItem(name, JSON.stringify(entry)); }
    catch { throw new Error(this.#kind.says.noStorage); }
  }

  /** The first entry of each target. */
  #each<Kept extends Entry>(returned: boolean): Found<Kept>[] {
    const first = new Map<string, Found<Kept>>();
    for (const found of this.#find<Kept>(returned)) if (!first.has(found.target)) first.set(found.target, found);
    return [...first.values()];
  }

  /**
   * The saved entries for this server, or for any server while this one has no name yet. An entry
   * that cannot be read stops no other. It stops only new work for its own target.
   */
  #find<Kept extends Entry>(returned: boolean, only?: string): Found<Kept>[] {
    const { prefix, returnedPrefix, older } = this.#kind;
    const start = returned ? returnedPrefix : prefix;
    const olderStart = returned ? older?.returnedPrefix : older?.prefix;
    const found: Found<Kept>[] = [];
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
        catch (error) { if (only !== undefined) throw error; }
      }
    } catch { if (only !== undefined) throw new Error(this.#kind.says.noStorage); }
    return found.sort((a, b) => PLACES.indexOf(a.place) - PLACES.indexOf(b.place));
  }
}

/** An ordinary press changes neither list, so no screen draws anything for it. */
function show<T>(store: Writable<T[]>, next: T[]): void {
  if (JSON.stringify(get(store)) !== JSON.stringify(next)) store.set(next);
}
