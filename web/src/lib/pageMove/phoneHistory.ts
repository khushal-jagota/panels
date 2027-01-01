/** The browser's own history, with the layers of a phone in it: the open sidebar, the open
 *  conversation, a sheet, and a file that is not in the address. Each has its own entry, so Back closes it.
 *  Every entry keeps a stamp, which says where it stands. An entry without one is a new page. */

import { hasFile } from "../pageSwipe/pageAddress";

export type PhoneLayer = "sidebar" | "conversation" | "file" | "sheet";
export type PhonePlace = {
  /** How many entries of the app stand before this one. */
  n: number;
  layer: PhoneLayer | null;
  /** The address of the entry before this one. */
  before: string | null;
  hash: string;
};
export type PhoneMove = {
  kind: "in" | "out" | "same";
  from: PhonePlace;
  to: PhonePlace;
  /** The entry was visited before. */
  returns: boolean;
  /** False when the browser has already moved the page itself. */
  slides: boolean;
  /** The layer that was open stays open under the new one. */
  covers: boolean;
};

type Stamp = Omit<PhonePlace, "hash">;
type View = {
  history: Pick<History, "state" | "length" | "pushState" | "replaceState" | "back">;
  location: { hash: string; replace: (address: string) => void };
};

/** The browser gives no sign when it drops a step back. */
const STEP_LOST_MS = 1000;
/** The browser keeps this many entries, so its count then says nothing. */
const MOST_ENTRIES = 50;

function stampOf(state: unknown): Stamp | null {
  const stamp = (state as { phone?: Stamp } | null)?.phone;
  return stamp && typeof stamp.n === "number" ? stamp : null;
}

/** Changes the address in place and keeps what the entry holds. */
export function replaceAddress(hash: string, view: View = window): void {
  if (view.location.hash === hash) return;
  const state: unknown = view.history?.state;
  view.location.replace(hash);
  if (stampOf(state)) view.history.replaceState(state, "");
}

export function createPhoneHistory(view: View, changed: (move: PhoneMove) => void, dropped = () => {}) {
  const { history, location } = view;
  const write = ({ n, layer, before }: PhonePlace, how: "pushState" | "replaceState") =>
    history[how]({ ...(history.state as object | null), phone: { n, layer, before } }, "");

  const kept = stampOf(history.state);
  let at: PhonePlace = { ...(kept ?? { n: 0, layer: null, before: null }), hash: location.hash };
  if (!kept) write(at, "replaceState");
  let entries = history.length;
  let step: { timer: ReturnType<typeof setTimeout> } | null = null;
  let waiting: (() => void)[] = [];
  let goesOut = false;
  /** The conversation or a sheet is over a file that the page still holds. A reload loses the file. */
  let overFile = false;

  function stepBack(): void {
    if (step) clearTimeout(step.timer);
    const pending = { timer: setTimeout(() => {
      look();
      if (step === pending) { goesOut = false; dropped(); stepped(); }
    }, STEP_LOST_MS) };
    step = pending;
    history.back();
  }

  function stepped(): void {
    if (step) clearTimeout(step.timer);
    step = null;
    const acts = waiting;
    waiting = [];
    for (const act of acts) run(act);
  }

  /** Reads where the browser is now. Any number of calls for one change give one move. */
  function look(browserMoved = false): void {
    const stamp = stampOf(history.state), hash = location.hash;
    const wasStep = step !== null;
    if (stamp && stamp.n === at.n && stamp.layer === at.layer && hash === at.hash) return;
    const from = at;
    const to: PhonePlace = stamp ? { ...stamp, hash } : { n: at.n + 1, layer: null, before: at.hash, hash };
    if (!stamp) write(to, "replaceState");
    // A page that opened over the sidebar goes back to the page under it, and a file that the page
    // held is gone.
    const uncovers = overFile && to.layer === "file" && to.n === from.n - 1;
    if (stamp && to.n !== from.n && (to.layer === "sheet" || to.layer === "file" && !uncovers || to.layer === "sidebar" && to.n < from.n)) return stepBack();
    overFile = overFile && from.layer === "sheet" && to.layer === "conversation";
    at = to;
    entries = history.length;
    const kind = goesOut || to.n < from.n ? "out" : to.n > from.n ? "in" : "same";
    goesOut = false;
    changed({ kind, from, to, returns: stamp !== null && to.n !== from.n, slides: !stamp || wasStep || !browserMoved, covers: false });
    if (wasStep) stepped();
  }

  function run(act: () => void): void {
    look();
    if (step) waiting.push(act);
    else act();
  }

  if (at.layer === "file" || at.layer === "sheet") stepBack();

  return {
    get at(): PhonePlace { return at; },
    look,
    open(layer: PhoneLayer, initial = false): void {
      run(() => {
        if (at.layer === layer || layer === "file" && overFile) return;
        const from = at;
        at = { n: from.n + 1, layer, before: from.hash, hash: from.hash };
        write(at, "pushState");
        entries = history.length;
        overFile = from.layer === "file" && (layer === "conversation" || layer === "sheet") || overFile && layer === "sheet";
        changed({ kind: "in", from, to: at, returns: false, slides: !initial, covers: overFile || layer === "sheet" });
      });
    },
    close(layer: PhoneLayer): void { run(() => {
      if (layer === "file") overFile = false;
      if (at.layer === layer) stepBack();
    }); },
    /** Opens a page that was chosen in the sidebar. It takes the place of the sidebar's entry. */
    choose(hash: string): void {
      run(() => {
        if (at.layer !== "sidebar") { location.hash = hash; return; }
        if (hash === at.hash) { stepBack(); return; }
        write({ ...at, layer: null }, "replaceState");
        replaceAddress(hash, view);
      });
    },
    /** Puts another page in the place of this one, also when a sheet over it asked for that. */
    replacePage(hash: string): void {
      this.close("sheet");
      run(() => replaceAddress(hash, view));
    },
    /** One level out. `exactly`: only the parent will do, not another page that came before. */
    out(parent: string, exactly: boolean): void {
      run(() => {
        // The pages of a file in a frame add entries that Back would step through.
        const framed = history.length !== entries || history.length >= MOST_ENTRIES;
        if (at.layer || at.n > 0 && !(exactly && (framed || at.before !== parent))) { stepBack(); return; }
        goesOut = true;
        replaceAddress(parent, view);
      });
    },
    end(): void {
      if (step) clearTimeout(step.timer);
      waiting = [];
      // In the wide layout an open file has an address. Review puts it on this entry.
      if (at.layer === "file" && !hasFile(at.hash)) write({ ...at, layer: null }, "replaceState");
      else if (at.layer) history.back();
    },
  };
}
