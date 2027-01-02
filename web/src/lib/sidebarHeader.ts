import { COMPACT_LAYOUT_MEDIA_QUERY } from "./compactLayout";
import type { HeaderPlacement } from "./crew/logic/places";
import { isMoving, move, release, type MotionValues } from "./motion/engine";

/** In pixels. In `big`, `wide` is the portrait of a card over 290px, `narrow` of one up to 290px, and
 *  `stack` of one whose name stands below it. `left` and `sink` place the portrait, `gap` and `right`
 *  stand beside the name, and `air` and `crewAir` above and below it. */
const SIZES = {
  desktop: { head: 48, avatar: 38, line: 20, x: 60, air: 12,
    big: { height: 80, wide: 86, narrow: 75, stack: 60, left: { wide: 3, narrow: 3 }, sink: { wide: 9, narrow: 9 }, gap: 11, right: 34, air: 3, crewAir: 14 } },
  phone: { head: 60, avatar: 52, line: 24, x: 72, air: 8,
    big: { height: 96, wide: 104, narrow: 88, stack: 72, left: { wide: 4, narrow: 0 }, sink: { wide: 12, narrow: 8 }, gap: 12, right: 36, air: 12, crewAir: 12 } },
};

/** Stops at each `yield` between reading and writing, so that many headers share one page layout. */
type LayoutSteps = Generator<void, void, void>;

function layOut(headers: LayoutSteps[]): void {
  while (headers.length) headers = headers.filter((steps) => !steps.next().done);
}

const waiting = new Map<HTMLElement, LayoutSteps>();

/** Lays out all headers of one change together, before the browser draws. */
function layOutTogether(header: HTMLElement, steps: LayoutSteps): void {
  if (!waiting.size) queueMicrotask(() => {
    const headers = [...waiting.values()];
    waiting.clear();
    layOut(headers);
  });
  waiting.set(header, steps);
}

type SizedHeader = { sizeChanged: () => boolean; steps: () => LayoutSteps };
const sized = new Map<Element, SizedHeader>();
let sizeObserver: ResizeObserver | undefined;
let visibility: IntersectionObserver | undefined;

function watchSizes(nodes: HTMLElement[], header: SizedHeader): () => void {
  sizeObserver ??= new ResizeObserver((entries) => {
    const changed = new Set(entries.flatMap(({ target }) => sized.get(target) ?? []));
    layOut([...changed].filter((each) => each.sizeChanged()).map((each) => each.steps()));
  });
  for (const node of nodes) { sized.set(node, header); sizeObserver.observe(node); }
  return () => { for (const node of nodes) { sized.delete(node); sizeObserver?.unobserve(node); } };
}

export function sidebarHeader(header: HTMLElement, { large, marked, crewed, title, onPlace }: { large: boolean; marked: boolean; crewed: boolean; title: string; onPlace?: (placement: HeaderPlacement) => void }) {
  const name = header.querySelector<HTMLElement>(".item-name")!;
  const signal = header.querySelector<HTMLElement>(".signal")!;
  visibility ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) target.toggleAttribute("data-visible", isIntersecting);
  });
  visibility.observe(header);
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
  let minimum = 0, measuredOnPhone = false;
  // A change of the Focus takes the height of the name from here, so it needs no page layout of its own.
  const nameHeights = new Map<string, number>();
  function* steps(instant: boolean): LayoutSteps {
    if (!width) {
      width = header.clientWidth;
      if (!width) return;
      yield;
    }
    const portrait = header.querySelector<HTMLElement>(".rail-avatar");
    const phone = matchMedia(COMPACT_LAYOUT_MEDIA_QUERY).matches;
    const sizes = phone ? SIZES.phone : SIZES.desktop;
    const { big } = sizes;
    const breadth = width <= 290 ? "narrow" : "wide";
    const inlineSize = big[breadth];
    header.toggleAttribute("data-large", large);
    header.toggleAttribute("data-narrow", large && breadth === "narrow");
    let stack = large && marked && width < 240;
    if (phone !== measuredOnPhone) { minimum = 0; measuredOnPhone = phone; }
    if (large && marked && !stack) {
      // Min-content is independent of the drag width. Measure again when the title or font changes.
      if (!minimum) {
        yield;
        name.style.width = "min-content";
        yield;
        minimum = name.offsetWidth;
        yield;
      }
      stack = minimum > width - inlineSize - big.gap - big.right;
    }
    header.toggleAttribute("data-stacked", stack);
    const size = !large ? sizes.avatar : stack ? big.stack : inlineSize;
    const x = !marked ? 0 : stack ? 12 : large ? size + big.gap : sizes.x;
    const available = width - (marked ? 0 : 12);
    const compactWidth = available - sizes.x - 30;
    if (stack && phone) name.style.width = compactWidth + "px";
    const bend = marked && width < 240 && (!stack || (phone && name.offsetHeight === sizes.line));
    const nameWidth = available - x - (stack ? 12 : large ? big.right : 30) + "px";
    name.style.width = nameWidth;
    const shape = `${large} ${stack} ${nameWidth}`;
    let titleText: ReturnType<typeof readTitle> | null = null;
    if (phone || !nameHeights.has(shape)) {
      yield;
      nameHeights.set(shape, name.offsetHeight);
      if (phone && large && marked && !stack) titleText = readTitle();
      yield;
    }
    textHeight = nameHeights.get(shape)!;
    header.toggleAttribute("data-wrapped", large && textHeight > sizes.line);
    const height = stack ? size + 32 + textHeight
      : large ? Math.max(big.height, textHeight + 2 * (crewed ? big.crewAir : big.air)) : Math.max(sizes.head, textHeight + sizes.air);
    const px = !large || stack ? 12 : big.left[breadth];
    const py = stack ? 12 : large ? height - size + big.sink[breadth] : (height - size) / 2;
    // Give the picture its final height once, even as the header animates.
    const print = large && header.querySelector<HTMLElement>(".print");
    if (print) print.style.height = height + "px";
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
    header.toggleAttribute("data-name-bends", name.hasAttribute("data-bend"));
    if (name.hasAttribute("data-bend")) {
      release(name);
      goals.delete(name);
      name.style.transform = "";
    } else {
      place(name, { x, y: stack ? size + 20 : (height - textHeight) / 2 }, instant);
    }
    if (large && marked) onPlace?.({ width, height, nameHeight: textHeight, stacked: stack, phone, portrait: size,
      crewLeft: stack ? size + 18 : phone ? big.wide + 8 : x - 1 });
  }

  function measureAgain(): LayoutSteps {
    width = 0;
    nameHeights.clear();
    return steps(true);
  }
  const unwatch = watchSizes([header, name], {
    sizeChanged: () => header.clientWidth !== width || name.offsetHeight !== textHeight,
    steps: measureAgain,
  });
  layOutTogether(header, measureAgain());
  document.fonts.ready.then(() => { minimum = 0; if (header.isConnected) layOutTogether(header, measureAgain()); });
  return {
    update(next: { large: boolean; marked: boolean; crewed: boolean; title: string }) {
      if (large === next.large && marked === next.marked && crewed === next.crewed && title === next.title) return;
      if (title !== next.title || marked !== next.marked) { minimum = 0; nameHeights.clear(); }
      const instant = marked !== next.marked;
      ({ large, marked, crewed, title } = next);
      layOutTogether(header, steps(instant));
    },
    destroy() {
      waiting.delete(header);
      unwatch();
      visibility?.unobserve(header);
      for (const node of goals.keys()) release(node);
    },
  };
}
