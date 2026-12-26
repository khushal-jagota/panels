import { COMPACT_LAYOUT_MEDIA_QUERY } from "./compactLayout";
import type { HeaderPlacement } from "./crew/logic/places";
import { isMoving, move, release, type MotionValues } from "./motion/engine";

/** In pixels. `wide` is the portrait of a big card over 290px, `narrow` of one up to 290px, and
 *  `stack` of one whose name stands below it. */
const SIZES = {
  desktop: { head: 48, avatar: 38, full: 76, wide: 80, narrow: 64, stack: 60, line: 20, x: 60, air: 12 },
  phone: { head: 60, avatar: 52, full: 96, wide: 104, narrow: 88, stack: 72, line: 24, x: 72, air: 8 },
};

/** Stops at each `yield` between reading and writing, so that many headers share one page layout. */
type LayoutSteps = Generator<void, void, void>;

function layOut(headers: LayoutSteps[]): void {
  while (headers.length) headers = headers.filter((steps) => !steps.next().done);
}

type SizedHeader = { sizeChanged: () => boolean; steps: () => LayoutSteps };
const sized = new Map<Element, SizedHeader>();
let sizeObserver: ResizeObserver | undefined;

function watchSizes(nodes: HTMLElement[], header: SizedHeader): () => void {
  sizeObserver ??= new ResizeObserver((entries) => {
    const changed = new Set(entries.flatMap(({ target }) => sized.get(target) ?? []));
    layOut([...changed].filter((each) => each.sizeChanged()).map((each) => each.steps()));
  });
  for (const node of nodes) { sized.set(node, header); sizeObserver.observe(node); }
  return () => { for (const node of nodes) { sized.delete(node); sizeObserver?.unobserve(node); } };
}

export function sidebarHeader(header: HTMLElement, { large, marked, title, onPlace }: { large: boolean; marked: boolean; title: string; onPlace?: (placement: HeaderPlacement) => void }) {
  const name = header.querySelector<HTMLElement>(".item-name")!;
  const signal = header.querySelector<HTMLElement>(".signal")!;
  const goals = new Map<HTMLElement, MotionValues>();

  function place(node: HTMLElement, target: MotionValues, instant: boolean) {
    const previous = goals.get(node);
    if (instant || !previous) release(node);
    else move(node, target, "move", { from: isMoving(node) ? undefined : previous });
    goals.set(node, target);
    const { x, y, scale, height } = target;
    if (height !== undefined) node.style.height = height + "px";
    if (x !== undefined) node.style.transform = `translate(${x}px,${y}px) scale(${scale ?? 1})`;
  }

  const range = document.createRange();
  function readTitle() {
    range.selectNodeContents(name);
    const text = range.getBoundingClientRect();
    return { width: text.width, height: text.height, top: text.top - name.getBoundingClientRect().top, lineHeight: parseFloat(getComputedStyle(name).lineHeight) };
  }
  function protectTitle(text: ReturnType<typeof readTitle>, x: number, y: number) {
    const right = x + text.width;
    if (right < width - 80 && text.height <= text.lineHeight) {
      header.style.removeProperty("--print-mask");
      return;
    }
    const top = y + text.top;
    const bottom = top + text.height;
    const px = (x: number) => Math.round(x) + "px";
    const vertical = `linear-gradient(to bottom, black ${px(top - 9)}, transparent ${px(top + 1)}, transparent ${px(bottom - 1)}, black ${px(bottom + 9)})`;
    const horizontal = `linear-gradient(to right, black ${px(x - 16)}, rgba(0,0,0,.24) ${px(x - 1)}, rgba(0,0,0,.24) ${px(right + 1)}, black ${px(right + 17)})`;
    header.style.setProperty("--print-mask", vertical + ", " + horizontal);
  }

  let width = 0, textHeight = 0;
  function* steps(instant: boolean): LayoutSteps {
    width = header.clientWidth;
    if (!width) return;
    const portrait = header.querySelector<HTMLElement>(".rail-avatar");
    const phone = matchMedia(COMPACT_LAYOUT_MEDIA_QUERY).matches;
    const sizes = phone ? SIZES.phone : SIZES.desktop;
    const small = width <= 290;
    const inlineSize = small ? sizes.narrow : sizes.wide;
    let stack = large && marked && width < 240;
    if (large && marked && !stack) {
      yield;
      // min-content excludes emergency breaks, so the longest word sets the width.
      name.style.width = "min-content";
      yield;
      stack = name.offsetWidth > width - inlineSize - 12 - 36;
      yield;
    }
    header.toggleAttribute("data-stacked", stack);
    const size = !large ? sizes.avatar : stack ? sizes.stack : inlineSize;
    const x = !marked ? 0 : stack ? 12 : large ? size + 12 : sizes.x;
    const available = width - (marked ? 0 : 12);
    const compactWidth = available - sizes.x - 30;
    if (stack) name.style.width = compactWidth + "px";
    const bend = marked && width < 240 && (!stack || name.offsetHeight === sizes.line);
    name.style.width = available - x - (stack ? 12 : large ? 36 : 30) + "px";
    yield;
    textHeight = name.offsetHeight;
    const titleText = large && marked && !stack ? readTitle() : null;
    yield;
    header.toggleAttribute("data-wrapped", large && textHeight > sizes.line);
    const height = stack ? size + 32 + textHeight
      : large ? Math.max(sizes.full, textHeight + 24) : Math.max(sizes.head, textHeight + sizes.air);
    const px = !large || stack ? 12 : small ? 0 : 4;
    const py = stack ? 12 : large ? height - size + (small ? 8 : 12) : (height - size) / 2;
    if (large) header.style.setProperty("--art-height", height + "px");
    if (titleText) protectTitle(titleText, x, (height - textHeight) / 2);
    else header.style.removeProperty("--print-mask");
    place(header, { height }, instant);
    if (portrait) place(portrait, { x: px, y: py, scale: size / 104 }, instant);
    if (large && marked) {
      release(signal);
      goals.delete(signal);
      signal.style.transform = "";
    } else {
      place(signal, { x: available - (large ? 28 : 30), y: (height - sizes.line) / 2 }, instant);
    }
    name.toggleAttribute("data-bend", bend && textHeight === sizes.line);
    if (name.hasAttribute("data-bend")) {
      release(name);
      goals.delete(name);
      name.style.transform = "";
    } else {
      place(name, { x, y: stack ? size + 20 : (height - textHeight) / 2 }, instant);
    }
    if (large && marked) onPlace?.({ width, height, nameHeight: textHeight, stacked: stack, portrait: size,
      crewLeft: stack ? size + 18 : (phone ? sizes.wide : size) + 8 });
  }

  const layout = (instant: boolean) => layOut([steps(instant)]);
  const unwatch = watchSizes([header, name], {
    sizeChanged: () => header.clientWidth !== width || name.offsetHeight !== textHeight,
    steps: () => steps(true),
  });
  layout(true);
  document.fonts.ready.then(() => { if (header.isConnected) layout(true); });
  return {
    update(next: { large: boolean; marked: boolean; title: string }) {
      if (large === next.large && marked === next.marked && title === next.title) return;
      const instant = marked !== next.marked;
      ({ large, marked, title } = next);
      layout(instant);
    },
    destroy() {
      unwatch();
      for (const node of goals.keys()) release(node);
    },
  };
}
