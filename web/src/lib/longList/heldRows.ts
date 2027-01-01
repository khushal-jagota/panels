import { compareRevision } from "../navigation/identity";
import type { RowRange } from "./longList";

/** How many pages stand in the page at once, around the screen. */
export const DRAWN_PAGES = 2;
/** How many pages are read before the scroll reaches them, and how many stay ready behind it. */
const PAGES_AHEAD = 3;
const PAGES_BEHIND = 1;
/** The scroll rests when the rows on the screen stay the same for this time. */
const REST_MS = 250;
/** A page that did not come is read once more after this time, also when the person holds still. */
const READ_AGAIN_MS = 1_000;
/** No answer has this start, so the list knows that the place it asked for is not complete yet. */
const NOT_COMPLETE = -1;

/** Rows as they stood in the whole list at one revision of the server. */
export type RowsAnswer<Row> = { first: number; total: number; rows: readonly Row[]; revision: string };
export type DrawnRows<Row> = { first: number; total: number; rows: readonly Row[]; answered: number };
/** One order of the whole list, with the rows of it that are here. */
type Order<Row> = { total: number; since: string; newest: string; rows: Map<number, { row: Row; revision: string }>; positions: Map<string, number> };

/** Keeps the rows that a long list read, and reads the next ones before the scroll reaches them.
 *  Rows of two orders never stand together: when the order changed, the old rows stay on the screen
 *  until the new ones around it are here. */
export function createHeldRows<Row>({ pageRows, key, read, draw, onrest }: {
  pageRows: number;
  key: (row: Row) => string;
  read: (start: number, signal: AbortSignal) => Promise<RowsAnswer<Row> | undefined>;
  draw: (rows: DrawnRows<Row>) => void;
  onrest: (seen: RowRange) => void;
}) {
  // Neighboring pages share one row. A page that was read after the order changed then does not fit its neighbor.
  const stride = pageRows - 1;
  const reading = new Map<number, AbortController>();
  let shown: Order<Row> | undefined;
  let next: Order<Row> | undefined;
  let place: number | undefined;
  let screen: RowRange | undefined;
  let backward = false;
  let lost = false;
  let rest: ReturnType<typeof setTimeout> | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  /** The pages that did not come since the last scroll. */
  const missed = new Set<number>();

  function put(order: Order<Row>, answer: RowsAnswer<Row>): void {
    answer.rows.forEach((row, index) => {
      const position = answer.first + index;
      const old = order.rows.get(position);
      if (old && compareRevision(answer.revision, old.revision) < 0) return;
      order.rows.set(position, { row, revision: answer.revision });
      order.positions.set(key(row), position);
    });
    if (compareRevision(answer.revision, order.newest) > 0) order.newest = answer.revision;
  }
  function orderOf(answer: RowsAnswer<Row>): Order<Row> {
    const order: Order<Row> = { total: answer.total, since: answer.revision, newest: answer.revision, rows: new Map(), positions: new Map() };
    put(order, answer);
    return order;
  }
  const fits = (order: Order<Row>, answer: RowsAnswer<Row>): boolean => order.total === answer.total && answer.rows.every((row, index) => {
    const there = order.rows.get(answer.first + index);
    return (!there || key(there.row) === key(row)) && (order.positions.get(key(row)) ?? answer.first + index) === answer.first + index;
  });
  function stopReads(): void {
    for (const controller of reading.values()) controller.abort();
    reading.clear();
  }
  function startOrder(answer: RowsAnswer<Row>): void {
    // The reads on their way can still bring the old order.
    stopReads();
    next = orderOf(answer);
  }
  /** An answer that is older than what is here and does not fit it is left out. */
  function accept(answer: RowsAnswer<Row>): void {
    const order = next ?? shown;
    if (!order) shown = orderOf(answer);
    else if (compareRevision(answer.revision, order.since) < 0) return;
    else if (fits(order, answer)) put(order, answer);
    else if (compareRevision(answer.revision, order.newest) >= 0) startOrder(answer);
  }
  /** The new order has the rows on the screen, and this many more on each side. */
  function covers(order: Order<Row>, old: Order<Row>, spare: number): boolean {
    const seen = screen ?? { first: 0, last: 0 };
    // The rows on the screen can stand this much further up or down in the new order.
    const moved = Math.abs(order.total - old.total) + spare;
    const last = Math.min(order.total - 1, seen.last + moved);
    for (let row = Math.max(0, Math.min(last, seen.first - moved)); row <= last; row++) if (!order.rows.has(row)) return false;
    return true;
  }
  function show(): void {
    // The scroll goes on while the rows around the screen are read. Without them, it would run into grey rows.
    if (next && shown && (covers(next, shown, pageRows / 2) || (reading.size === 0 && covers(next, shown, 0)))) { shown = next; next = undefined; }
    if (!shown || place === undefined) return;
    const { rows, total } = shown;
    const count = DRAWN_PAGES * pageRows;
    const start = Math.max(0, Math.min(place, total - count));
    const end = Math.min(total, start + count);
    const within = (row: number) => Math.max(start, Math.min(end - 1, row));
    const middle = [screen?.first ?? start, screen?.last ?? start].map(within).find((row) => rows.has(row));
    if (middle === undefined) return;
    let first = middle, stop = middle + 1;
    while (first > start && rows.has(first - 1)) first--;
    while (stop < end && rows.has(stop)) stop++;
    draw({ first, total, rows: Array.from({ length: stop - first }, (_, index) => rows.get(first + index)!.row),
      answered: first === start && stop === end ? place : NOT_COMPLETE });
  }
  function readAround(): void {
    const order = next ?? shown;
    if (!order || place === undefined) return;
    const seen = screen ?? { first: place, last: place };
    const within = (row: number) => Math.max(0, Math.min(order.total - 1, row));
    const pageOf = (row: number) => Math.floor(within(row) / stride);
    const isHere = (first: number, last: number) => {
      for (let row = first; row <= Math.min(last, order.total - 1); row++) if (!order.rows.has(row)) return false;
      return true;
    };
    const before = (backward ? PAGES_AHEAD : PAGES_BEHIND) * pageRows, after = (backward ? PAGES_BEHIND : PAGES_AHEAD) * pageRows;
    const from = pageOf(seen.first - before), to = pageOf(seen.last + after);
    const middle = Math.floor((seen.first + seen.last) / 2);
    for (const [start, controller] of reading) if (start + pageRows <= from * stride || start > to * stride) { controller.abort(); reading.delete(start); }
    const starts = Array.from({ length: to - from + 1 }, (_, index) => (from + index) * stride).sort((a, b) => Math.abs(a + pageRows / 2 - middle) - Math.abs(b + pageRows / 2 - middle));
    // After a far jump, one answer brings the whole screen, also where two pages meet on it. The other
    // pages wait for it, because the server answers one read at a time.
    if (!order.rows.has(within(middle)) && !shown?.rows.has(middle)) starts.splice(0, starts.length, Math.max(0, Math.min(order.total - pageRows, middle - pageRows / 2)));
    for (const first of starts) if (!isHere(first, first + stride) && !reading.has(first)) void readPage(first);
  }
  async function readPage(start: number): Promise<void> {
    const controller = new AbortController();
    reading.set(start, controller);
    const answer = await read(start, controller.signal).catch(() => undefined);
    if (controller.signal.aborted) return;
    reading.delete(start);
    if (!answer?.rows.length) {
      if (!missed.has(start)) again ??= setTimeout(() => { again = undefined; readAround(); }, READ_AGAIN_MS);
      missed.add(start);
      show();
      return;
    }
    missed.delete(start);
    accept(answer);
    readAround();
    show();
  }

  return {
    /** The rows of the live request. */
    live(answer: RowsAnswer<Row>, current: boolean): void {
      if (!current) lost = true;
      // While the connection was lost, the order can have changed at any place.
      else if (lost) { lost = false; startOrder(answer); shown ??= next; }
      else accept(answer);
      place ??= answer.first;
      if (!shown) return;
      readAround();
      show();
    },
    ask(start: number): void {
      backward = place !== undefined && start < place;
      place = start;
      missed.clear();
      readAround();
      show();
    },
    see(seen: RowRange): void {
      if (screen?.first === seen.first && screen.last === seen.last) return;
      screen = seen;
      clearTimeout(rest);
      rest = setTimeout(() => onrest(seen), REST_MS);
    },
    destroy(): void {
      clearTimeout(rest);
      clearTimeout(again);
      stopReads();
    },
  };
}
export type HeldRows<Row> = ReturnType<typeof createHeldRows<Row>>;
