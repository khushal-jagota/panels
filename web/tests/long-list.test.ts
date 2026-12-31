import { afterEach, describe, expect, it, vi } from "vitest";
import { createHeldRows, type DrawnRows, type RowsAnswer } from "../src/lib/longList/heldRows";
import { createLongList, nextStart } from "../src/lib/longList/longList";

const ROW = 20;
const LIMIT = 60;

/** A list of 300 rows of 20 px, in a view of 10 rows. Only the rows that are here have a box. */
function longList() {
  const listeners = new Map<string, () => void>();
  const view = { first: 0, count: LIMIT, limit: LIMIT, total: 300, rowHeight: ROW, answered: 0, ask: vi.fn<(start: number) => void>() };
  let scrollTop = 0;
  const surface = {
    getBoundingClientRect: () => ({ top: 0, bottom: 10 * ROW, height: 10 * ROW }),
    addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
    removeEventListener: vi.fn(),
  } as unknown as HTMLElement;
  const rows = () => Array.from({ length: view.count }, (_, index) => {
    const top = (view.first + index) * ROW - scrollTop;
    return { getBoundingClientRect: () => ({ top, bottom: top + ROW }) } as HTMLElement;
  });
  const waiting = vi.fn<(value: boolean) => void>();
  const list = createLongList(surface, rows, () => view, waiting);
  return {
    list, view, waiting,
    scrollToRow(row: number) { scrollTop = row * ROW; listeners.get("scroll")!(); },
    answer(start: number) { view.first = view.answered = start; list.look(); },
  };
}

type Row = { id: string; title: string };

/** A server with 600 rows. Each change is one revision. A read answers with the list at the time of the read. */
function scrolledList() {
  let list: Row[] = Array.from({ length: 600 }, (_, index) => ({ id: `t${index}`, title: `Job ${index}` }));
  let revision = 1, live = 0, connected = true, readsFail = false, liveMoves = true;
  let drawn: DrawnRows<Row> | undefined;
  let seen = { first: 0, last: 19 };
  const waiting: (() => void)[] = [];
  const reads: number[] = [];
  const moves: number[] = [];
  const answer = (start: number): RowsAnswer<Row> => ({ first: start, total: list.length, revision: String(revision), rows: list.slice(start, start + LIMIT) });
  const held = createHeldRows<Row>({
    pageRows: LIMIT, key: (row) => row.id,
    read(start, signal) {
      reads.push(start);
      const value = answer(start), sent = connected && !readsFail;
      return new Promise((resolve, reject) => { waiting.push(() => { if (signal.aborted || !sent) reject(new Error("lost")); else resolve(value); }); });
    },
    draw(next) { drawn = next; },
    onrest(rows) { live = Math.max(0, rows.first - 20); moves.push(live); if (liveMoves) held.live(answer(live), true); },
  });
  held.live(answer(0), true);
  return {
    held, reads, moves,
    /** The answers of the reads up to now come, the last read first. */
    async arrive() { for (const come of waiting.splice(0).reverse()) come(); for (let turn = 0; turn < 5; turn++) await Promise.resolve(); },
    scrollTo(first: number) { seen = { first, last: first + 19 }; held.see(seen); held.ask(Math.max(0, first - 50)); },
    change(edit: (rows: Row[]) => Row[], tellLive = true) { list = edit(list); revision++; if (tellLive && connected) held.live(answer(live), true); },
    /** The connection stays, but reads fail, and the live request brings nothing new. */
    failReads(fail: boolean) { readsFail = fail; liveMoves = !fail; },
    connect(on: boolean) { connected = on; held.live(answer(live), on); },
    screen: () => drawn!.rows.slice(seen.first - drawn!.first, seen.last + 1 - drawn!.first),
    drawn: () => drawn!,
    server: (from: number, to: number) => list.slice(from, to),
  };
}
const newWorker = { id: "new", title: "New" };
const join = (rows: Row[]) => [newWorker, ...rows];
const leave = (id: string) => (rows: Row[]) => rows.filter((row) => row.id !== id);


async function readsAheadAndFollowsAtRest() {
  const list = scrolledList();
  await list.arrive();
  for (let first = 25; first <= 400; first += 25) {
    list.scrollTo(first);
    expect(list.screen()).toEqual(list.server(first, first + 20));
    await list.arrive();
    vi.advanceTimersByTime(100);
  }
  expect(list.moves).toEqual([]);
  const read = list.reads.length;
  list.scrollTo(200);
  expect(list.screen()).toEqual(list.server(200, 220));
  expect(list.reads.length).toBe(read);
  vi.advanceTimersByTime(300);
  expect(list.moves).toEqual([180]);
}

const changes: [string, (rows: Row[]) => Row[]][] = [
  ["becomes Done", join],
  ["is reopened above the screen", leave("t120")],
  ["is reopened on the screen", leave("t305")],
  ["becomes Done while another one is reopened", (rows: Row[]) => join(leave("t305")(rows))],
];
async function neverMixesTwoOrders(change: string, edit: (rows: Row[]) => Row[]) {
  const list = scrolledList();
  await list.arrive();
  list.scrollTo(300);
  // First the screen, then the pages around it.
  await list.arrive();
  expect(list.screen()).toEqual(list.server(300, 320));
  await list.arrive();
  const before = list.server(0, 600);
  // One read is on its way with the old order when the change comes.
  list.scrollTo(330);
  list.change(edit);
  const after = list.server(0, 601);
  for (let first = 330; first <= 450; first += 20) {
    list.scrollTo(first);
    const { first: start, rows, total } = list.drawn();
    const order = [before, after].find((all) => JSON.stringify(all.slice(start, start + rows.length)) === JSON.stringify(rows));
    expect(order?.length, change).toBe(total);
    expect(list.screen(), change).toHaveLength(20);
    await list.arrive();
  }
  await list.arrive();
  expect(list.screen()).toEqual(list.server(450, 470));
  expect(list.drawn().total).toBe(after.length);
}

async function keepsTheOldRowsUntilTheRowsAroundTheScreenAreHere() {
  const list = scrolledList();
  await list.arrive();
  // The live rows end just below the screen when the order changes, and the scroll goes on.
  list.scrollTo(35);
  list.change(join);
  list.scrollTo(45);
  expect(list.screen()).toHaveLength(20);
  await list.arrive();
  expect(list.screen()).toEqual(list.server(45, 65));

  // When the reads around the screen fail, the live rows still replace the old ones.
  const broken = scrolledList();
  await broken.arrive();
  broken.scrollTo(20);
  broken.failReads(true);
  broken.change(join);
  await broken.arrive();
  expect(broken.screen()).toEqual(broken.server(20, 40));
}

async function correctsAHiddenSwapAtRest() {
  const list = scrolledList();
  await list.arrive();
  list.scrollTo(300);
  await list.arrive();
  vi.advanceTimersByTime(300);
  await list.arrive();
  list.change((rows) => join(leave("t500")(rows)), false);
  list.scrollTo(420);
  await list.arrive();
  expect(new Set(list.drawn().rows.map(({ id }) => id)).size).toBe(list.drawn().rows.length);
  vi.advanceTimersByTime(300);
  await list.arrive();
  expect(list.screen()).toEqual(list.server(420, 440));
}

async function readsAMissedPageOnceMoreWhileThePersonHoldsStill() {
  const list = scrolledList();
  await list.arrive();
  list.failReads(true);
  list.scrollTo(300);
  await list.arrive();
  expect(list.screen()).toEqual([]);
  const read = list.reads.length;
  vi.advanceTimersByTime(900);
  expect(list.reads.length).toBe(read);
  list.failReads(false);
  vi.advanceTimersByTime(200);
  expect(list.reads.length).toBe(read + 1);
  await list.arrive();
  expect(list.screen()).toEqual(list.server(300, 320));

  // A page that fails again waits for the next scroll, so a server in trouble gets no steady stream of reads.
  const broken = scrolledList();
  await broken.arrive();
  broken.failReads(true);
  broken.scrollTo(300);
  for (let turn = 0; turn < 5; turn++) { await broken.arrive(); vi.advanceTimersByTime(2_000); }
  expect(broken.reads.filter((start) => start === 279 || start === 280)).toHaveLength(2);
}

async function showsWhatChangedAtRestAndAfterALostConnection() {
  const list = scrolledList();
  await list.arrive();
  list.scrollTo(300);
  await list.arrive();
  list.change((rows) => rows.map((row) => row.id === "t305" ? { ...row, title: "Renamed" } : row));
  vi.advanceTimersByTime(300);
  expect(list.screen()[5].title).toBe("Renamed");

  list.connect(false);
  list.change((rows) => join(leave("t400")(rows)));
  list.scrollTo(100);
  await list.arrive();
  expect(list.screen()).toHaveLength(20);
  list.connect(true);
  await list.arrive();
  await list.arrive();
  for (const first of [100, 280, 100]) {
    list.scrollTo(first);
    await list.arrive();
    expect(list.screen()).toEqual(list.server(first, first + 20));
  }
}

describe("long lists", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const start = () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    return longList();
  };

  it("keeps its rows until the person comes near an end of them, and has the next rows of Workers before the scroll reaches them", async () => {
    const view = { first: 100, count: LIMIT, limit: LIMIT, total: 300 };
    expect(nextStart({ first: 125, last: 134 }, view)).toBe(100);
    expect(nextStart({ first: 145, last: 154 }, view)).toBe(120);
    expect(nextStart({ first: 105, last: 114 }, view)).toBe(80);
    expect(nextStart({ first: 0, last: 9 }, view)).toBe(0);
    expect(nextStart({ first: 290, last: 299 }, view)).toBe(240);
    // An answer of 30 rows at the end of the list stays there, although the list asked for 60.
    expect(nextStart({ first: 25, last: 44 }, { first: 20, count: 30, limit: LIMIT, total: 50 })).toBe(20);
    vi.useFakeTimers();
    await readsAheadAndFollowsAtRest();
  });

  it("asks for the place where a fast scroll stops, not for each place on the way, and shows there what changed meanwhile", async () => {
    const { scrollToRow, view } = start();
    for (let row = 60; row <= 240; row += 20) scrollToRow(row);
    vi.advanceTimersByTime(1_000);
    expect(view.ask.mock.calls).toEqual([[35], [215]]);
    await correctsAHiddenSwapAtRest();
    await readsAMissedPageOnceMoreWhileThePersonHoldsStill();
    await showsWhatChangedAtRestAndAfterALostConnection();
  });

  it("does not let an old answer replace rows on the screen, and never mixes two orders of the list", async () => {
    const { list, scrollToRow, view, waiting } = start();
    scrollToRow(200);
    expect(waiting).toHaveBeenLastCalledWith(true);
    expect(list.leavesTheScreen({ first: 175, count: LIMIT, answered: 175 })).toBe(false);
    vi.advanceTimersByTime(200);
    scrollToRow(0);
    expect(view.ask).toHaveBeenLastCalledWith(0);
    expect(waiting).toHaveBeenLastCalledWith(false);
    expect(list.leavesTheScreen({ first: 175, count: LIMIT, answered: 175 })).toBe(true);
    expect(list.leavesTheScreen({ first: 0, count: LIMIT, answered: 0 })).toBe(false);
    for (const [change, edit] of changes) await neverMixesTwoOrders(change, edit);
    await keepsTheOldRowsUntilTheRowsAroundTheScreenAreHere();
  });
});
