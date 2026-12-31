import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHeldRows, type DrawnRows, type RowsAnswer } from "../src/lib/longList/heldRows";

const PAGE = 60;
type Row = { id: string; title: string };

/** A server with 600 rows. Each change is one revision. A read answers with the list at the time of the read. */
function scrolledList() {
  let list: Row[] = Array.from({ length: 600 }, (_, index) => ({ id: `t${index}`, title: `Job ${index}` }));
  let revision = 1, live = 0, connected = true;
  let drawn: DrawnRows<Row> | undefined;
  let seen = { first: 0, last: 19 };
  const waiting: (() => void)[] = [];
  const reads: number[] = [];
  const moves: number[] = [];
  const answer = (start: number): RowsAnswer<Row> => ({ first: start, total: list.length, revision: String(revision), rows: list.slice(start, start + PAGE) });
  const held = createHeldRows<Row>({
    pageRows: PAGE, key: (row) => row.id,
    read(start, signal) {
      reads.push(start);
      const value = answer(start), sent = connected;
      return new Promise((resolve, reject) => { waiting.push(() => { if (signal.aborted || !sent) reject(new Error("lost")); else resolve(value); }); });
    },
    draw(next) { drawn = next; },
    onrest(rows) { live = Math.max(0, rows.first - 20); moves.push(live); held.live(answer(live), true); },
  });
  held.live(answer(0), true);
  return {
    held, reads, moves,
    /** The answers of the reads up to now come, the last read first. */
    async arrive() { for (const come of waiting.splice(0).reverse()) come(); for (let turn = 0; turn < 5; turn++) await Promise.resolve(); },
    scrollTo(first: number) { seen = { first, last: first + 19 }; held.see(seen); held.ask(Math.max(0, first - 50)); },
    change(edit: (rows: Row[]) => Row[], tellLive = true) { list = edit(list); revision++; if (tellLive && connected) held.live(answer(live), true); },
    connect(on: boolean) { connected = on; held.live(answer(live), on); },
    screen: () => drawn!.rows.slice(seen.first - drawn!.first, seen.last + 1 - drawn!.first),
    drawn: () => drawn!,
    server: (from: number, to: number) => list.slice(from, to),
  };
}
const newWorker = { id: "new", title: "New" };
const join = (rows: Row[]) => [newWorker, ...rows];
const leave = (id: string) => (rows: Row[]) => rows.filter((row) => row.id !== id);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("has the next rows before the scroll reaches them, and moves the live request only when the scroll rests", async () => {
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
});

it.each([
  ["becomes Done", join],
  ["is reopened above the screen", leave("t120")],
  ["is reopened on the screen", leave("t305")],
  ["becomes Done while another one is reopened", (rows: Row[]) => join(leave("t305")(rows))],
])("never mixes two orders when a Worker %s during a scroll", async (_, edit) => {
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
    expect(order?.length).toBe(total);
    expect(list.screen()).toHaveLength(20);
    await list.arrive();
  }
  await list.arrive();
  expect(list.screen()).toEqual(list.server(450, 470));
  expect(list.drawn().total).toBe(after.length);
});

it("corrects a swap that the live rows and the number did not show when the scroll rests", async () => {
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
});

it("shows a new title when the scroll rests, and every change that a lost connection hid", async () => {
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
});
