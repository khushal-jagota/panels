/** One way to load a long list. The server sends some of the rows and says where they stand in the
 *  whole list. Gaps with grey rows hold the place of the others, so the scrollbar is true. */

/** A fast scroll asks at most this often. The answer to a place already left is of no use. */
const ASK_EVERY_MS = 120;

export type LongListView = {
  /** The position of the first row that is here, and how many rows are here. */
  first: number;
  count: number;
  /** The most rows that one answer brings. */
  limit: number;
  total: number;
  rowHeight: number;
  /** The start that the rows here were asked with. */
  answered: number;
  ask: (start: number) => void;
  /** The rows on the screen, after each scroll and each change. */
  onseen?: (seen: RowRange) => void;
};

export type RowRange = { first: number; last: number };

/** Where the rows must start so that the person does not reach a gap soon. It is the present start
 *  while there are enough rows on both sides of the screen. */
export function nextStart(seen: RowRange, { first, count, limit, total }: Pick<LongListView, "first" | "count" | "limit" | "total">): number {
  const end = first + count;
  // One answer can bring fewer rows than the limit, when many lists share the server's budget.
  const reach = count || limit;
  const spare = Math.max(0, reach - (seen.last - seen.first + 1));
  const near = Math.floor(spare / 4);
  if (count > 0 && (first === 0 || seen.first - near >= first) && (end >= total || seen.last + near < end)) return first;
  return Math.max(0, Math.min(total - reach, seen.first - Math.floor(spare / 2)));
}

/** Hold the row at the top of the view where it stands, through a change of the rows around it.
 *  Call it before the change, and what it returns after. At the very top the list stays at the top. */
export function holdTopRow(surface: HTMLElement, rows: () => readonly HTMLElement[]): () => void {
  const top = surface.getBoundingClientRect().top;
  const held = surface.scrollTop <= 0 ? [] : rows().map((node) => ({ node, box: node.getBoundingClientRect() }))
    .filter(({ box }) => box.bottom > top).map(({ node, box }) => ({ node, offset: box.top - top }));
  const focused = surface.contains(document.activeElement) && document.activeElement !== surface;
  return () => {
    const still = held.find(({ node }) => surface.contains(node));
    if (still) {
      const moved = still.node.getBoundingClientRect().top - surface.getBoundingClientRect().top - still.offset;
      if (Math.abs(moved) >= 0.5) surface.scrollTop += moved;
    }
    // The focused row can leave the page. Without a focus here, the next Page Down moves the page.
    if (focused && !surface.contains(document.activeElement)) surface.focus({ preventScroll: true });
  };
}

export function createLongList(surface: HTMLElement, rows: () => readonly HTMLElement[], read: () => LongListView | null, onWaiting: (waiting: boolean) => void = () => {}) {
  let asked: number | null = null;
  let wanted: number | null = null;
  let askedAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function seen(view: LongListView): { range: RowRange; waiting: boolean } | null {
    const boxes = rows().map((node) => node.getBoundingClientRect());
    const frame = surface.getBoundingClientRect();
    if (!boxes.length || !frame.height) return null;
    const start = boxes[0].top, end = boxes[boxes.length - 1].bottom;
    const at = (y: number): number => {
      if (y < start) return view.first + Math.floor((y - start) / view.rowHeight);
      if (y >= end) return view.first + view.count + Math.floor((y - end) / view.rowHeight);
      return view.first + Math.max(0, boxes.findLastIndex((box) => box.top <= y));
    };
    const within = (row: number) => Math.max(0, Math.min(view.total - 1, row));
    return {
      range: { first: within(at(frame.top)), last: within(at(frame.bottom - 1)) },
      waiting: (view.first > 0 && frame.top < start) || (view.first + view.count < view.total && frame.bottom > end),
    };
  }

  function look(): void {
    clearTimeout(timer);
    const view = read();
    const now = view && seen(view);
    if (!view || !now) return;
    onWaiting(now.waiting);
    view.onseen?.(now.range);
    if (asked === view.answered) asked = null;
    const start = nextStart(now.range, asked === null ? view : { ...view, first: asked, count: Math.min(view.limit, view.total - asked) });
    if (start === (asked ?? view.first)) return;
    const rest = askedAt + ASK_EVERY_MS - performance.now();
    if (rest > 0) { timer = setTimeout(look, rest); return; }
    asked = wanted = start;
    askedAt = performance.now();
    view.ask(start);
  }

  /** Rows for a place that the person already left again must not replace the rows on the screen. */
  function leavesTheScreen(next: Pick<LongListView, "first" | "count" | "answered">): boolean {
    const view = read();
    const now = view && seen(view);
    if (!now || now.waiting || wanted === null || wanted === next.answered) return false;
    return next.first > now.range.first || next.first + next.count <= now.range.last;
  }

  surface.addEventListener("scroll", look, { passive: true });
  const sizes = new ResizeObserver(look);
  sizes.observe(surface);
  return {
    look,
    leavesTheScreen,
    destroy() {
      clearTimeout(timer);
      sizes.disconnect();
      surface.removeEventListener("scroll", look);
    },
  };
}
