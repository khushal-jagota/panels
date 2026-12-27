import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("long lists", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const start = () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    return longList();
  };

  it("keeps its rows until the person comes near an end of them", () => {
    const view = { first: 100, count: LIMIT, limit: LIMIT, total: 300 };
    expect(nextStart({ first: 125, last: 134 }, view)).toBe(100);
    expect(nextStart({ first: 145, last: 154 }, view)).toBe(120);
    expect(nextStart({ first: 105, last: 114 }, view)).toBe(80);
    expect(nextStart({ first: 0, last: 9 }, view)).toBe(0);
    expect(nextStart({ first: 290, last: 299 }, view)).toBe(240);
    // An answer of 30 rows at the end of the list stays there, although the list asked for 60.
    expect(nextStart({ first: 25, last: 44 }, { first: 20, count: 30, limit: LIMIT, total: 50 })).toBe(20);
  });

  it("asks for the place where a fast scroll stops, not for each place on the way", () => {
    const { scrollToRow, view } = start();
    for (let row = 60; row <= 240; row += 20) scrollToRow(row);
    vi.advanceTimersByTime(1_000);
    expect(view.ask.mock.calls).toEqual([[35], [215]]);
  });

  it("does not let an old answer replace rows on the screen", () => {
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
  });
});
