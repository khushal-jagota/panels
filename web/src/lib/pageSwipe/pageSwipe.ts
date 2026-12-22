/** The two-finger swipe in the Mac app: back and forward through the pages the reader visited.
 *
 *  Depth is the normal move: the page slides off, and a copy of the other page moves under it at
 *  a slower pace. The live page then arrives behind that copy, which leaves once the page is
 *  drawn, so the reader never waits. With no copy to show, the page moves a little and fades
 *  into the other (the short slide). Inside an open file, the swipe presses the viewer's own
 *  Back and Forward.
 *
 *  The window's history is the one list of visited pages. Nothing here keeps its own. */
import { desktopBridge } from "../../desktop/bridge";
import { move, release } from "../motion/engine";
import { wideLayout } from "../stage/frame.svelte";
import { ARRIVAL_WAIT_MS, DEPTH_SHIFT, GIVE_PX, GIVE_SOFTNESS_PX, SHORT_REACH_PX, SHORT_SHIFT_PX } from "./config";
import { createSwipeGesture, swipeGoes, type SwipeDirection } from "./logic/gesture";
import { copyPage, createPageCopies, PAGE_SCROLL, setReturningConversation, type PageCopy } from "./pageCopies";

/** The part of the Navigation API that the swipe reads. TypeScript's DOM types lack it. */
type HistoryPlace = { key: string; index: number; url: string | null };
type PageHistory = EventTarget & {
  currentEntry: HistoryPlace | null;
  entries(): HistoryPlace[];
  traverseTo(key: string): { committed: Promise<unknown>; finished: Promise<unknown> };
};
type PlaceChange = Event & { from: HistoryPlace };

const VIEWER = "[data-ticket-artifact]:not([data-artifact-waiting])";
/** What is open over the page and takes the reader's input. A tooltip or a preview does not. */
const OPEN_LAYER = "dialog[open], :popover-open:not([role='tooltip'], .rail-hover-panel)";
const BUSY = ":is(.skeleton-region, .conversation-transcript-region)[aria-busy='true']";

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

/** Which ways this element, or one around it, can still scroll sideways. */
function sidewaysRoom(target: Element | null): { back: boolean; forward: boolean } {
  const room = { back: false, forward: false };
  for (let node = target; node; node = node.parentElement) {
    const most = node.scrollWidth - node.clientWidth;
    if (most <= 1) continue;
    const overflow = node.ownerDocument.defaultView?.getComputedStyle(node).overflowX;
    const scrolls = overflow === "auto" || overflow === "scroll" || node === node.ownerDocument.scrollingElement && overflow !== "hidden";
    if (!scrolls) continue;
    room.back ||= node.scrollLeft > 0;
    room.forward ||= node.scrollLeft < most - 1;
  }
  return room;
}

/** A mouse wheel turned sideways: Shift, or whole wheel steps. A trackpad scrolls in pixels. */
function fromMouse(event: WheelEvent): boolean {
  const steps = (event as WheelEvent & { wheelDeltaX?: number }).wheelDeltaX ?? 0;
  return event.shiftKey || (steps !== 0 && steps % 120 === 0);
}

type Swipe = {
  reach: number;
  draw: (part: number) => void;
  end: (goes: boolean) => void;
};

let wheelInFrame: ((event: WheelEvent) => void) | null = null;
/** A scroll inside an open file's frame, which never reaches the page around it. */
export function pageSwipeWheel(event: WheelEvent): void {
  wheelInFrame?.(event);
}

/** Starts the swipe on `frame`, the page's place in the window. `page` is the live page in it
 *  and `layer` holds the copies. `readAhead` starts the reads of the page at an address. */
export function startPageSwipe(parts: {
  frame: HTMLElement; page: HTMLElement; layer: HTMLElement; readAhead: (hash: string) => void;
}): () => void {
  const { frame, page, layer, readAhead } = parts;
  const history = (window as unknown as { navigation?: PageHistory }).navigation;
  const bridge = desktopBridge();
  if (!history || !bridge?.swipeBetweenPages || !bridge.onScrollEnd) return () => {};

  const copies = createPageCopies();
  let allowedByMac = false;
  let swipe: Swipe | null = null;
  /** How much of the way the swipe went, from 0 to 1. */
  let part = 0;
  let swipeTarget: Element | null = null;
  /** Ends the last move at once, for a swipe that starts before it is over. */
  let settle: (() => void) | null = null;
  /** From the lift of a swipe that goes, until its page has changed. */
  let turning = false;

  const placeAt = (direction: SwipeDirection): HistoryPlace | null =>
    history.entries()[(history.currentEntry?.index ?? -2) + direction] ?? null;

  function clear(): void {
    settle = null;
    layer.replaceChildren();
    for (const name of ["data-page-swipe", "data-page-swipe-plain"]) frame.removeAttribute(name);
    release(page);
    page.style.removeProperty("transform");
    page.style.removeProperty("opacity");
  }

  const shift = (node: HTMLElement, x: number) => { node.style.transform = `translate(${x}px, 0px)`; };

  const goTo = (place: HistoryPlace) => () => history!.traverseTo(place.key).committed;

  /** Changes the page. From the lift until this ends, `turning` keeps a new swipe away. */
  async function change(turn: () => unknown): Promise<void> {
    try { await turn(); } catch { /* The place is gone: the page stays. */ }
    turning = false;
  }

  /** Whether a part that the reader sees still loads. A conversation at rest says that its hidden
   *  transcript loads for as long as it stays closed. */
  const loading = () => [...page.querySelectorAll(BUSY)].some((part) =>
    !part.closest("[data-conversation-dock-state='rest'] [data-conversation-pane]"));

  /** The live page has drawn: nothing in it loads or still fades in. */
  async function arrived(): Promise<void> {
    const start = performance.now();
    for (let still = 0; still < 2 && performance.now() - start < ARRIVAL_WAIT_MS;) {
      await nextFrame();
      const moving = page.getAnimations({ subtree: true }).some((animation) => animation.playState === "running"
        && Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)));
      still = !turning && !moving && !loading() ? still + 1 : 0;
    }
  }

  function depth(direction: SwipeDirection, place: HistoryPlace, target: PageCopy): Swipe {
    const width = frame.clientWidth;
    const shade = document.createElement("div");
    shade.className = "page-swipe-shade";
    const back = direction < 0;
    frame.dataset.pageSwipe = back ? "back" : "forward";
    layer.replaceChildren(...(back ? [target.node, shade] : [shade, target.node]));
    target.placeScrolls();
    // Where each stands for a part of the way: the page in front, the page beneath, the shade.
    const front = (part: number) => (back ? part : 1 - part) * width;
    const under = (part: number) => (back ? 1 - part : part) * -DEPTH_SHIFT * width;
    const shaded = (part: number) => (back ? 1 - part : part);
    let at = 0;
    return {
      reach: width,
      draw(part) {
        at = part;
        shift(back ? page : target.node, front(part));
        shift(back ? target.node : page, under(part));
        shade.style.opacity = String(shaded(part));
      },
      end(goes) {
        const to = goes ? 1 : 0;
        turning = goes;
        // The page that leaves goes on as a copy, so the live page can change behind both. A page
        // with a file in a frame has no copy, so it leaves itself and changes once it is away.
        const left = goes ? copyPage(page) : null;
        let leaving: HTMLElement = page;
        if (left) {
          copies.keep(history!.currentEntry!.key, left);
          leaving = left.node;
          if (back) layer.append(leaving); else layer.prepend(leaving);
          left.placeScrolls();
          page.style.removeProperty("transform");
          frame.dataset.pageSwipe = "leaving";
        }
        const run = (node: HTMLElement, x: (part: number) => number) =>
          move(node, { x: x(to) }, "move", { from: { x: x(at) }, hold: true }).finished;
        const moves = Promise.all([
          run(back ? leaving : target.node, front),
          run(back ? target.node : leaving, under),
          move(shade, { opacity: shaded(to) }, "move", { from: { opacity: shaded(at) }, hold: true }).finished,
        ]);
        let over = false;
        const done = () => {
          if (over) return;
          over = true;
          for (const node of [leaving, target.node, shade]) { release(node); node.style.removeProperty("transform"); }
          clear();
        };
        settle = done;
        void (async () => {
          if (!goes) { await moves; done(); return; }
          setReturningConversation(target.conversation);
          // The first frame of the move is on its way before the page's own work starts.
          if (left) await nextFrame().then(nextFrame); else await moves;
          await Promise.all([moves, change(goTo(place))]);
          if (over) return;
          // Only the copy of the page that arrives stays, over the live page.
          frame.dataset.pageSwipe = "leaving";
          for (const node of [...layer.children]) if (node !== target.node) node.remove();
          release(page);
          page.style.removeProperty("transform");
          await arrived();
          if (over) return;
          const scroll = page.querySelector(PAGE_SCROLL);
          if (scroll) scroll.scrollTop = target.pageScroll;
          await nextFrame();
          done();
        })();
      },
    };
  }

  /** The page, or the file in the viewer, moves a little and fades, and the next one comes the
   *  same way. `turn` changes it between the two. */
  function shortSlide(direction: SwipeDirection, moved: HTMLElement, turn: () => unknown): Swipe {
    frame.toggleAttribute("data-page-swipe-plain", true);
    const away = (part: number) => -direction * SHORT_SHIFT_PX * part;
    let at = 0;
    return {
      reach: SHORT_REACH_PX,
      draw(part) {
        at = part;
        shift(moved, away(part));
        moved.style.opacity = String(Math.max(0, 1 - 2 * part));
      },
      end(goes) {
        turning = goes;
        let over = false;
        const done = () => {
          if (over) return;
          over = true;
          release(moved);
          moved.style.removeProperty("transform");
          moved.style.removeProperty("opacity");
          clear();
        };
        settle = done;
        const from = { x: away(at), opacity: Math.max(0, 1 - 2 * at) };
        void (async () => {
          if (goes) {
            setReturningConversation(null);
            await move(moved, { x: away(0.5), opacity: 0 }, "state", { from, hold: true }).finished;
            await change(turn);
            await nextFrame();
            if (over) return;
            await move(moved, { x: 0, opacity: 1 }, "move", { from: { x: -away(0.5), opacity: 0 }, hold: true }).finished;
          } else await move(moved, { x: 0, opacity: 1 }, "move", { from, hold: true }).finished;
          done();
        })();
      },
    };
  }

  /** No page that way: the page gives a little, over the bare gutter, and comes back. */
  function nowhere(direction: SwipeDirection): Swipe {
    let at = 0;
    return {
      reach: frame.clientWidth,
      draw(part) {
        at = -direction * GIVE_PX * (1 - Math.exp(-part * frame.clientWidth / GIVE_SOFTNESS_PX));
        shift(page, at);
      },
      end() {
        settle = clear;
        void move(page, { x: 0 }, "move", { from: { x: at }, hold: true }).finished.then(() => { if (settle === clear) clear(); });
      },
    };
  }

  function start(direction: SwipeDirection): Swipe {
    settle?.();
    // A conversation that is open over a file covers the viewer, so the swipe is the page's.
    const viewer = page.querySelector("[data-conversation-dock-state='opened']") ? null : page.querySelector(VIEWER);
    const step = viewer?.querySelector<HTMLButtonElement>(`[data-ticket-artifact-${direction < 0 ? "back" : "forward"}]:not(:disabled)`);
    const body = viewer?.querySelector<HTMLElement>(".ticket-artifact-body");
    if (step && body) return shortSlide(direction, body, () => step.click());
    const place = placeAt(direction);
    if (!place) return nowhere(direction);
    readAhead(new URL(place.url ?? location.href).hash);
    const copy = copies.get(place.key);
    return copy ? depth(direction, place, copy) : shortSlide(direction, page, goTo(place));
  }

  const gesture = createSwipeGesture({
    allows() {
      if (!allowedByMac || turning || !wideLayout.current || frame.closest("[inert]") || document.querySelector(OPEN_LAYER)) return { back: false, forward: false };
      const room = sidewaysRoom(swipeTarget);
      return { back: !room.back, forward: !room.forward };
    },
    begin(direction) { swipe = start(direction); part = 0; swipe.draw(0); },
    travel(px) {
      if (!swipe) return;
      part = Math.min(1, px / swipe.reach);
      swipe.draw(part);
    },
    lift(speed) {
      const ended = swipe;
      swipe = null;
      ended?.end(swipeGoes(part, speed));
    },
  });

  function wheel(event: WheelEvent): void {
    // A page in a file that answers the scroll itself keeps it. Ctrl is a pinch.
    if (!gesture.swiping && (event.defaultPrevented || event.ctrlKey || fromMouse(event))) return;
    swipeTarget = event.target as Element | null;
    gesture.wheel({ deltaX: event.deltaX, deltaY: event.deltaY, time: event.timeStamp,
      momentum: (event as WheelEvent & { momentum?: boolean }).momentum === true });
  }
  const lifted = () => gesture.lifted(performance.now());

  /** The page is still as the reader left it when its place in the history changes. */
  function placeChanged(event: Event): void {
    const { from } = event as PlaceChange;
    if (from.key === history!.currentEntry?.key) return;
    if (!turning) { settle?.(); setReturningConversation(null); }
    if (allowedByMac && layer.childElementCount === 0) copies.keep(from.key, copyPage(page));
  }

  // The reader changes the setting in macOS and comes back to the window.
  const readSetting = () => void bridge.swipeBetweenPages!().then((allowed) => { allowedByMac = allowed; }, () => { allowedByMac = false; });
  readSetting();
  const stopScrollEnd = bridge.onScrollEnd(lifted);
  window.addEventListener("focus", readSetting);
  window.addEventListener("blur", lifted);
  frame.addEventListener("wheel", wheel, { passive: true });
  history.addEventListener("currententrychange", placeChanged);
  wheelInFrame = wheel;
  return () => {
    clear();
    stopScrollEnd();
    window.removeEventListener("focus", readSetting);
    window.removeEventListener("blur", lifted);
    frame.removeEventListener("wheel", wheel);
    history.removeEventListener("currententrychange", placeChanged);
    wheelInFrame = null;
  };
}
