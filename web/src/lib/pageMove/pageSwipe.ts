/** Every page comes back as the reader left it, by the swipe, by Back and by a link, in the wide layout.
 *
 *  The two-finger swipe is the Mac app's: back and forward through the pages the reader visited.
 *  Depth is its normal move: the page slides off, and a copy of the other page moves under it at
 *  a slower pace. The live page then arrives behind that copy, which leaves once the page is
 *  drawn, so the reader never waits. With no copy to show, the page moves a little and fades
 *  into the other (the short slide). Inside an open file, the swipe presses the viewer's own
 *  Back and Forward.
 *
 *  The window's history is the one list of visited pages. Nothing here keeps its own. */
import { desktopBridge } from "../../desktop/bridge";
import { pageAt, viewAt } from "../pageSwipe/pageAddress";
import { blockScroll } from "../pageKit/blockScroll.svelte";
import { phonePlace } from "./travel.svelte";
import { move, release } from "../motion/engine";
import { wideLayout } from "../stage/frame.svelte";
import { listenForUserScroll } from "../workspaceRailInteraction";
import { ARRIVAL_WAIT_MS, GIVE_PX, GIVE_SOFTNESS_PX, PAGES_KEPT, PLACE_WAIT_MS, PRESS_SLACK_PX, SHORT_REACH_PX, SHORT_SHIFT_PX } from "../pageSwipe/config";
import { depth } from "../pageSwipe/logic/depth";
import { createSwipeGesture, swipeGoes, type SwipeDirection } from "../pageSwipe/logic/gesture";
import { copyPage, type PageCopy } from "../pageSwipe/pageCopies";
import { layerIsOpen, pageEnters, pageLoads, sidewaysRoom } from "../pageSwipe/pageState";
import { pageCover, pageScroll, placeOf, setReturningPlace, type PagePlace } from "../pageSwipe/pagePlace.svelte";

/** The part of the Navigation API that the swipe reads. TypeScript's DOM types lack it. */
type HistoryPlace = { key: string; index: number; url: string | null };
type PageHistory = EventTarget & {
  currentEntry: HistoryPlace | null;
  entries(): HistoryPlace[];
  traverseTo(key: string): { committed: Promise<unknown>; finished: Promise<unknown> };
};
type PlaceChange = Event & { from: HistoryPlace; navigationType: string | null };

const VIEWER = "[data-ticket-artifact]:not([data-artifact-waiting])";
const PRESSABLE = "a, button, [role=button], input, textarea, [contenteditable=true]";
const PRESSES = ["pointerdown", "mousedown", "mouseup", "click", "contextmenu"];
const RELEASES = ["pointerup", "pointercancel"];

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

/** Whether the movement is a whole number of mouse wheel steps. A trackpad scrolls in pixels. */
function wholeWheelSteps(event: WheelEvent): boolean {
  const steps = (event as WheelEvent & { wheelDeltaX?: number }).wheelDeltaX ?? 0;
  return steps !== 0 && steps % 120 === 0;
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

/** The page follows its address in the task that says it changed. A step between two places with one
 *  address says nothing. */
const addressChanged = () => new Promise<void>((done) => {
  addEventListener("hashchange", () => done(), { once: true });
  setTimeout(done, 100);
});

/** Starts the returns, and the swipe in the Mac app, on `frame`, the page's place in the window. `page` is the live page in it
 *  and `layer` holds the copies. `readAhead` starts the reads of the page at an address, and
 *  `copyStands` says whether that page still opens as its copy shows it. */
export function startPageReturns(parts: {
  frame: HTMLElement; page: HTMLElement; layer: HTMLElement; readAhead: (hash: string) => void; copyStands: (hash: string) => boolean;
}): () => void {
  const { frame, page, layer, readAhead, copyStands } = parts;
  const history = (window as unknown as { navigation?: PageHistory }).navigation;
  const bridge = desktopBridge();
  if (!history) return () => {};

  /** The last pages, by the view at their address: where the reader left each one, and
   *  a copy of it when it can have one. */
  const pages = new Map<string, { place: PagePlace; copy: PageCopy | null }>();
  let allowedByMac = false;
  let swipe: Swipe | null = null;
  /** How much of the way the swipe went, from 0 to 1. */
  let part = 0;
  let swipeTarget: Element | null = null;
  /** Ends the last move at once, for a swipe that starts before it is over. */
  let settle: (() => void) | null = null;
  /** From the lift of a swipe that goes, until its page has changed. */
  let turning = false;
  /** The copy that stands over the live page until that page has drawn. */
  let cover: PageCopy | null = null;
  /** The place that the page on screen still has to go to. */
  let returning: PagePlace | null = null;
  /** The page has not drawn at its place yet, so it shows a wrong one. What is kept of it stays as it
   *  is, until the page has drawn or the reader scrolls. */
  let unsettled = false;
  /** From a press until its click has landed. */
  let pressing = false;
  let arrival = 0;
  /** The page that a swipe is on its way to, or null for a step inside a file. A change to any other
   *  page is the reader's, and it ends the swipe. */
  let bound: string | null = null;
  let trip = 0;

  const hashOf = (place: HistoryPlace): string => new URL(place.url ?? location.href).hash;
  /** A page is one page, however often the history holds it, so it has one place and one copy. */
  const keptAs = (place: HistoryPlace): string => viewAt(hashOf(place));
  const placeAt = (direction: SwipeDirection): HistoryPlace | null =>
    history.entries()[(history.currentEntry?.index ?? -2) + direction] ?? null;

  function still(node: HTMLElement): void {
    release(node);
    node.style.removeProperty("transform");
    node.style.removeProperty("opacity");
  }

  // Adding or removing the transform changes the origin of fixed HTML without resizing its slot.
  function originChanged(): void {
    window.dispatchEvent(new Event("page-swipe-origin"));
  }

  /** Back to the page alone, or to the page with the copy that stands over it. */
  function rest(): void {
    settle = null;
    for (const node of [...layer.children]) if (node !== cover?.node) node.remove();
    if (cover) { still(cover.node); frame.dataset.pageSwipe = "over"; }
    else frame.removeAttribute("data-page-swipe");
    frame.removeAttribute("data-page-swipe-plain");
    still(page);
    originChanged();
  }

  function setCover(copy: PageCopy | null): void {
    cover = copy;
    pageCover.up = copy !== null;
  }

  function uncover(): void {
    setCover(null);
    rest();
  }

  /** Keeps the page as the reader leaves it, and returns its copy. */
  function keep(left: HistoryPlace): PageCopy | null {
    if (unsettled) return null;
    const key = keptAs(left);
    const copy = copyPage(page);
    pages.delete(key);
    pages.set(key, { place: placeOf(page), copy });
    if (pages.size > PAGES_KEPT) pages.delete(pages.keys().next().value!);
    return copy;
  }

  const shift = (node: HTMLElement, x: number) => { node.style.transform = `translate(${x}px, 0px)`; };

  const goTo = (to: HistoryPlace) => () => history!.traverseTo(to.key).committed;

  /** Changes the page. From the lift until this ends, `turning` keeps a new swipe away. */
  async function change(turn: () => unknown, mine: number): Promise<void> {
    try { await turn(); } catch { /* The place is gone: the page stays. */ }
    // The address has changed, and the page follows it in the next task.
    await nextFrame();
    if (mine === trip) turning = false;
  }

  /** Puts the page where the reader left it. It waits for a page that is still too short, and a page
   *  that has drawn and stayed shorter goes as far as it can. */
  function goToPlace(drawn: boolean): void {
    const scroll = pageScroll(page);
    if (!scroll || !returning) return;
    const most = scroll.scrollHeight - scroll.clientHeight;
    if (drawn || most >= returning.scroll) scroll.scrollTop = Math.min(most, returning.scroll);
  }

  const atPlace = () => !returning || Math.abs((pageScroll(page)?.scrollTop ?? returning.scroll) - returning.scroll) < 1;

  /** Follows a page that came back until it has drawn: nothing in it loads or still fades in.
   *  Its copy leaves then, or after a second. A slower page still goes to its place. */
  async function arrive(): Promise<void> {
    const mine = ++arrival;
    const start = performance.now();
    for (let quiet = 0; mine === arrival && (cover || returning || unsettled);) {
      await nextFrame();
      if (mine !== arrival) return;
      const waited = performance.now() - start;
      goToPlace(false);
      quiet = !pageLoads(page) && !pageEnters(page) ? quiet + 1 : 0;
      if (quiet >= 2) goToPlace(true);
      // A press can be on a link that leaves this page, so its click lands first.
      if ((quiet >= 2 || waited > PLACE_WAIT_MS) && !pressing) stopReturning(true);
      if (cover && !settle && !swipe && (!returning || waited > ARRIVAL_WAIT_MS)) uncover();
    }
  }

  /** The page goes no further to its place. `settled`: where it stands now is where the reader is. */
  function stopReturning(settled: boolean): void {
    returning = null;
    setReturningPlace(null);
    if (settled) unsettled = false;
  }

  /** The loop of an earlier arrival ends here, so it cannot take this place for its own. */
  function goingTo(place: PagePlace | null): void {
    arrival += 1;
    returning = place;
    unsettled = place !== null;
    setReturningPlace(place);
  }

  function depthSwipe(direction: SwipeDirection, to: HistoryPlace, target: PageCopy): Swipe {
    const width = frame.clientWidth;
    const shade = document.createElement("div");
    shade.className = "page-swipe-shade";
    const back = direction < 0;
    // A page that has not drawn yet moves as the copy that stands over it.
    const standing = cover;
    const here = standing?.node ?? page;
    frame.dataset.pageSwipe = standing ? "over" : back ? "back" : "forward";
    if (back) layer.prepend(target.node, shade); else layer.append(shade, target.node);
    target.placeScrolls();
    // Where each stands for a part of the way: the page in front, the page beneath, the shade.
    const place = (part: number) => depth(back ? 1 - part : part, width);
    const front = (part: number) => place(part).front;
    const under = (part: number) => place(part).under;
    const shaded = (part: number) => place(part).shade;
    let at = 0;
    return {
      reach: width,
      draw(part) {
        at = part;
        shift(back ? here : target.node, front(part));
        shift(back ? target.node : here, under(part));
        shade.style.opacity = String(shaded(part));
      },
      end(goes) {
        const end = goes ? 1 : 0;
        const mine = ++trip;
        // The page that leaves goes on as a copy, so the live page can change behind both. A page
        // that has no copy leaves itself, and changes once it is away.
        let leaving = here;
        if (goes) {
          turning = true;
          bound = to.key;
          const left = standing ?? keep(history!.currentEntry!);
          if (!standing && left) {
            leaving = left.node;
            if (back) layer.append(leaving); else layer.prepend(leaving);
            left.placeScrolls();
            page.style.removeProperty("transform");
            frame.dataset.pageSwipe = "over";
          }
        }
        const run = (node: HTMLElement, x: (part: number) => number) =>
          move(node, { x: x(end) }, "move", { from: { x: x(at) }, hold: true }).finished;
        const moves = Promise.all([
          run(back ? leaving : target.node, front),
          run(back ? target.node : leaving, under),
          move(shade, { opacity: shaded(end) }, "move", { from: { opacity: shaded(at) }, hold: true }).finished,
        ]);
        const done = () => {
          if (settle !== done) return;
          still(leaving);
          still(target.node);
          rest();
        };
        settle = done;
        if (!goes) { void moves.then(done); return; }
        void (async () => {
          // The first frame of the move is on its way before the page's own work starts.
          if (leaving !== page) await nextFrame().then(nextFrame); else await moves;
          if (mine !== trip) return;
          setCover(target);
          goingTo(pages.get(keptAs(to))?.place ?? null);
          await change(goTo(to), mine);
          if (mine !== trip) return;
          void arrive();
          await moves;
          done();
        })();
      },
    };
  }

  /** The page, or the file in the viewer, moves a little and fades, and the next one comes the
   *  same way. `turn` changes it between the two. */
  function shortSlide(direction: SwipeDirection, moved: HTMLElement, turn: () => unknown, to: HistoryPlace | null): Swipe {
    if (cover) uncover();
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
        const mine = ++trip;
        turning = goes;
        bound = to?.key ?? null;
        const done = () => {
          if (settle !== done) return;
          still(moved);
          rest();
        };
        settle = done;
        const from = { x: away(at), opacity: Math.max(0, 1 - 2 * at) };
        void (async () => {
          if (goes) {
            await move(moved, { x: away(0.5), opacity: 0 }, "state", { from, hold: true }).finished;
            if (mine !== trip) return;
            if (to) { keep(history!.currentEntry!); goingTo(pages.get(keptAs(to))?.place ?? null); }
            await change(turn, mine);
            if (mine !== trip) return;
            if (to) void arrive();
            if (settle !== done) return;
            await move(moved, { x: 0, opacity: 1 }, "move", { from: { x: -away(0.5), opacity: 0 }, hold: true }).finished;
          } else await move(moved, { x: 0, opacity: 1 }, "move", { from, hold: true }).finished;
          done();
        })();
      },
    };
  }

  /** No page that way: the page gives a little, over the bare gutter, and comes back. */
  function nowhere(direction: SwipeDirection): Swipe {
    if (cover) uncover();
    let at = 0;
    return {
      reach: frame.clientWidth,
      draw(part) {
        at = -direction * GIVE_PX * (1 - Math.exp(-part * frame.clientWidth / GIVE_SOFTNESS_PX));
        shift(page, at);
      },
      end() {
        settle = rest;
        void move(page, { x: 0 }, "move", { from: { x: at }, hold: true }).finished.then(() => { if (settle === rest) rest(); });
      },
    };
  }

  function start(direction: SwipeDirection): Swipe {
    settle?.();
    // A conversation that is open over a file covers the viewer, so the swipe is the page's.
    const viewer = page.querySelector("[data-conversation-dock-state='opened']") ? null : page.querySelector(VIEWER);
    const step = viewer?.querySelector<HTMLButtonElement>(`[data-ticket-artifact-${direction < 0 ? "back" : "forward"}]:not(:disabled)`);
    const body = viewer?.querySelector<HTMLElement>(".ticket-artifact-body");
    if (step && body) return shortSlide(direction, body, () => step.click(), null);
    const place = placeAt(direction);
    if (!place) return nowhere(direction);
    readAhead(hashOf(place));
    const copy = copyStands(hashOf(place)) ? pages.get(keptAs(place))?.copy : null;
    return copy ? depthSwipe(direction, place, copy) : shortSlide(direction, page, goTo(place), place);
  }

  const gesture = createSwipeGesture({
    allows() {
      if (turning) return null;
      if (!allowedByMac || !wideLayout.current || frame.closest("[inert]") || layerIsOpen()) return { back: false, forward: false };
      const room = sidewaysRoom(swipeTarget);
      return { back: !room.back, forward: !room.forward };
    },
    begin(direction) {
      swipe = start(direction);
      part = 0;
      swipe.draw(0);
      originChanged();
    },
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
    // A page in a file that answers the scroll itself keeps it. Ctrl is a pinch, and
    // Shift turns a mouse wheel sideways.
    if (!gesture.swiping && (event.defaultPrevented || event.ctrlKey || event.shiftKey)) return;
    swipeTarget = event.target as Element | null;
    gesture.wheel({ deltaX: event.deltaX, deltaY: event.deltaY, time: event.timeStamp,
      momentum: (event as WheelEvent & { momentum?: boolean }).momentum === true, wheelSteps: wholeWheelSteps(event) });
  }
  const lifted = () => gesture.lifted(performance.now());

  /** The page changed. When the reader did that, also in the middle of a swipe, their choice stands
   *  and the swipe is over. The page is still as they left it. */
  function placeChanged(event: Event): void {
    const { from } = event as PlaceChange;
    const now = history!.currentEntry?.key;
    if (phonePlace.on || from.key === now || turning && (bound === null || bound === now)) return;
    trip += 1;
    turning = false;
    if (swipe) { swipe = null; gesture.drop(); }
    settle?.();
    keep(from);
    goingTo(null);
    uncover();
    const to = history!.currentEntry;
    // An open file or conversation changes the address of a page that stays.
    if (to && pageAt(hashOf(from)) !== pageAt(hashOf(to))) void returnTo(to, (event as PlaceChange).navigationType === "traverse");
  }

  /** The reader went to a page without a swipe. It shows at its place from its first frame, or its
   *  copy stands over it until it has drawn. A link asks for the page itself, so its conversation
   *  opens only on the way back. */
  async function returnTo(to: HistoryPlace, back: boolean): Promise<void> {
    const left = pages.get(keptAs(to));
    if (!left || keptAs(to) === "review" || blockScroll.request) return;
    const mine = trip;
    goingTo(back ? left.place : { ...left.place, conversation: null });
    await addressChanged();
    await nextFrame();
    if (mine !== trip) return;
    goToPlace(false);
    const copyShowsIt = back || left.place.conversation?.state !== "opened";
    if (left.copy && copyShowsIt && copyStands(hashOf(to)) && (pageLoads(page) || !atPlace())) {
      setCover(left.copy);
      layer.append(left.copy.node);
      left.copy.placeScrolls();
      rest();
    }
    void arrive();
  }

  /** The live page has the same control at the pressed place as the copy that stands over it. */
  function copyShows(target: EventTarget | null): boolean {
    const live = target instanceof Element ? target.closest(PRESSABLE) : null;
    if (!live || !cover) return false;
    // A link that was renamed since still leads to the same page.
    const does = (control: Element) => control.getAttribute("href") ?? control.textContent;
    const at = live.getBoundingClientRect();
    return [...cover.node.querySelectorAll(PRESSABLE)].some((shown) => {
      const box = shown.getBoundingClientRect();
      return does(shown) === does(live) && Math.abs(box.top - at.top) < PRESS_SLACK_PX && Math.abs(box.left - at.left) < PRESS_SLACK_PX;
    });
  }

  /** A press on a copy lands when the live page has the same control there, and the copy leaves. Any
   *  other press on a copy, or on a page in the middle of a move, would land on something else. It is
   *  ignored to its click and no further. A click that the app makes itself always lands. */
  let pressIgnored = false;
  function press(event: Event): void {
    if (!event.isTrusted) return;
    if (event.type === "pointerdown") {
      pressing = true;
      if (cover && !settle && !swipe && copyShows(event.target)) uncover();
      pressIgnored = layer.childElementCount > 0 || settle !== null;
    }
    if (!pressIgnored) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  /** The click comes with the release, in the same task. */
  function released(): void {
    setTimeout(() => { pressing = false; pressIgnored = false; });
  }

  /** Once the reader scrolls or presses, nothing moves the page to its old place, and no copy hides
   *  it. After a press the page can still be on its way, so its kept place stays the old one until it
   *  has drawn. The momentum of the swipe itself is not the reader. */
  function readerActed(event: Event): void {
    if (!returning && !unsettled && !cover) return;
    if (event.type === "wheel") {
      const { deltaX, deltaY, momentum } = event as WheelEvent & { momentum?: boolean };
      if (momentum || Math.abs(deltaY) <= Math.abs(deltaX) || !page.contains(event.target as Node)) return;
    }
    // A press on the scroll area itself is on its scroll bar.
    stopReturning(event.type !== "pointerdown" || event.target === pageScroll(page));
  }

  // The reader changes the setting in macOS and comes back to the window.
  const swipes = bridge?.swipeBetweenPages && bridge.onScrollEnd ? bridge : null;
  const readSetting = () => void swipes?.swipeBetweenPages!().then((allowed) => { allowedByMac = allowed; }, () => { allowedByMac = false; });
  readSetting();
  const stopScrollEnd = swipes?.onScrollEnd!(lifted);
  window.addEventListener("focus", readSetting);
  window.addEventListener("blur", lifted);
  // Anywhere in the window, also over the sidebar. Only the page moves.
  window.addEventListener("wheel", wheel, { passive: true });
  const stopReaderScroll = listenForUserScroll(window, readerActed);
  page.addEventListener("pointerdown", readerActed);
  for (const kind of PRESSES) frame.addEventListener(kind, press, { capture: true });
  for (const kind of RELEASES) window.addEventListener(kind, released, { capture: true });
  history.addEventListener("currententrychange", placeChanged);
  wheelInFrame = wheel;
  return () => {
    trip += 1;
    goingTo(null);
    uncover();
    stopScrollEnd?.();
    stopReaderScroll();
    page.removeEventListener("pointerdown", readerActed);
    for (const kind of PRESSES) frame.removeEventListener(kind, press, { capture: true });
    for (const kind of RELEASES) window.removeEventListener(kind, released, { capture: true });
    window.removeEventListener("focus", readSetting);
    window.removeEventListener("blur", lifted);
    window.removeEventListener("wheel", wheel);
    history.removeEventListener("currententrychange", placeChanged);
    wheelInFrame = null;
  };
}
