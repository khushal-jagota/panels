/** The one way to move between pages in the wide layout. A swipe, a key, an arrow, Close and Esc all
 *  come here with a step (`steps.ts`), and the page slides.
 *
 *  Depth: the page slides off, and a copy of the other page moves under it at a slower pace. The live
 *  page then arrives behind that copy, which leaves once the page is drawn, so the reader never waits.
 *  A page without a copy slides in empty and fills. There is no other movement: a new kind of page or
 *  content changes what a copy shows (`pageCopies.ts`), never how the page moves.
 *
 *  A click changes the page at once. History restores the visit that the reader left. */
import { desktopBridge } from "../../desktop/bridge";
import type { GroupVisit } from "../groupsLeft";
import { pageAt } from "../pageSwipe/pageAddress";
import { blockScroll } from "../pageKit/blockScroll.svelte";
import { isTextBox } from "../keyboard/shortcuts";
import { pauseLinkHover } from "../linkHover.svelte";
import { phonePlace } from "./travel.svelte";
import { move, release } from "../motion/engine";
import { wideLayout } from "../stage/frame.svelte";
import { createArrival, keptPages, originChanged } from "./arrival";
import { beforePageChange } from "./window";
import { entryKey, goBy, slidesPages, stepAt, type Step } from "./steps";
import { GIVE_PX, GIVE_SOFTNESS_PX, PICTURE_FRESH_MS, PRESS_SLACK_PX } from "../pageSwipe/config";
import { depth } from "../pageSwipe/logic/depth";
import { createSwipeGesture, swipeGoes, type SwipeDirection } from "../pageSwipe/logic/gesture";
import { copyPage, emptyPage, type PageCopy } from "../pageSwipe/pageCopies";
import { pictureFrames } from "../pageSwipe/framePictures";
import { layerIsOpen, pageLoads, sidewaysRoom } from "../pageSwipe/pageState";
import { pageCover, returnConversation, setReturningPlace, type PagePlace } from "../pageSwipe/pagePlace.svelte";

const PRESSABLE = "a, button, [role=button], input, textarea, [contenteditable=true]";
const PRESSES = ["pointerdown", "mousedown", "mouseup", "click", "contextmenu"];
const RELEASES = ["pointerup", "pointercancel"];

/** The page can leave after one of these, and a press that only taps leaves no time for the picture. */
const LEADS_AWAY = ["pointerdown", "pointerover", "keydown"];

/** Command-[ and Command-Left go back, and Command-] and Command-Right go forward. The arrows move the
 *  caret in a text field. */
export function stepOfKey(key: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented">, editable: boolean): SwipeDirection | null {
  if (key.defaultPrevented || !key.metaKey || key.ctrlKey || key.altKey || key.shiftKey) return null;
  if (key.key === "[" || key.key === "ArrowLeft" && !editable) return -1;
  return key.key === "]" || key.key === "ArrowRight" && !editable ? 1 : null;
}
function stepKey(event: KeyboardEvent): void {
  const direction = stepOfKey(event, isTextBox(event.target));
  if (direction === null || layerIsOpen()) return;
  // In a browser, the page before the first one of the app can be another site.
  if (!desktopBridge() && !stepAt(direction)) return;
  event.preventDefault();
  if (!event.repeat) goBy(direction);
}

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

/** A scroll inside a frame, which never reaches the page around it. `room` says which ways something in
 *  the frame can still scroll. */
export type FrameScroll = { deltaX: number; deltaY: number; age: number; momentum: boolean; wheelSteps: boolean; room: { back: boolean; forward: boolean } };

let scrollInFrame: ((scroll: FrameScroll, frame: Element | null) => void) | null = null;
export function pageSwipeScroll(scroll: FrameScroll, frame: Element | null): void {
  if (Number.isFinite(scroll.deltaX) && Number.isFinite(scroll.deltaY) && Number.isFinite(scroll.age)) scrollInFrame?.(scroll, frame);
}

/** What a frame says of its scroll. Ctrl is a pinch, and Shift turns a mouse wheel sideways. */
export function frameScroll(event: WheelEvent): FrameScroll | null {
  if (event.defaultPrevented || event.ctrlKey || event.shiftKey) return null;
  // Each frame has its own clock.
  const now = (event.view ?? window).performance.now();
  return { deltaX: event.deltaX, deltaY: event.deltaY, age: now - event.timeStamp,
    momentum: (event as WheelEvent & { momentum?: boolean }).momentum === true, wheelSteps: wholeWheelSteps(event),
    room: sidewaysRoom(event.target as Element | null) };
}

/** Starts the returns, and the swipe in the Mac app, on `frame`, the page's place in the window. `page` is the live page in it
 *  and `layer` holds the copies. `readAhead` starts the reads of the page at an address, and
 *  `copyStands` says whether that page still opens as its copy shows it. */
export function startPageReturns(parts: {
  frame: HTMLElement; page: HTMLElement; layer: HTMLElement; readAhead: (hash: string, groups?: GroupVisit) => void; copyStands: (hash: string, groups?: GroupVisit) => boolean;
}): () => void {
  const { frame, page, layer, readAhead, copyStands } = parts;
  const bridge = desktopBridge();
  const pages = keptPages(page, copyStands);
  const arrival = createArrival(page, () => {
    if (!settle && !swipe && cover) uncover();
    else if (cover) setCover(null);
  });
  let allowedByMac = false;
  let swipe: Swipe | null = null;
  /** How much of the way the swipe went, from 0 to 1. */
  let part = 0;
  let room = { back: false, forward: false };
  /** Ends the last move at once, for a swipe that starts before it is over. */
  let settle: (() => void) | null = null;
  /** From the lift of a swipe that goes, until its page has changed. */
  let turning = false;
  /** The copy that stands over the live page until that page has drawn. */
  let cover: PageCopy | null = null;
  /** The step that a slide takes. A change to any other page is the reader's, and it ends the slide. */
  let bound: Step | null = null;
  const isBound = (to: string, key?: string) => bound !== null && (bound.key === null ? bound.hash === null || bound.hash === to : bound.key === key);
  let trip = 0;
  /** The step of the window's history that the page stands on. */
  let here = entryKey();

  function still(node: HTMLElement): void {
    release(node);
    node.style.removeProperty("transform");
    node.style.removeProperty("opacity");
  }

  function rest(): void {
    settle = null;
    pauseLinkHover(false);
    for (const node of [...layer.children]) if (node !== cover?.node) node.remove();
    if (cover) { still(cover.node); frame.dataset.pageSwipe = "over"; }
    else frame.removeAttribute("data-page-swipe");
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

  function keep(): PageCopy | null {
    if (arrival.pending || cover) return null;
    return pages.save(location.hash, here);
  }

  const shift = (node: HTMLElement, x: number) => { node.style.transform = `translate(${x}px, 0px)`; };

  /** Changes the page. From the lift until this ends, `turning` keeps a new swipe away. */
  async function change(turn: () => unknown, mine: number): Promise<boolean> {
    try {
      await turn();
    } catch {
      // The history entry disappeared. Never apply its saved position to the current page.
      if (mine === trip) {
        arrival.cancel();
        setCover(null);
        settle?.();
      }
      return false;
    } finally {
      if (mine === trip) turning = false;
    }
    return mine === trip;
  }

  /** Review is one page, wherever the reader came to it from, so its last copy counts. */
  const lastSeen = (hash: string, entry?: string | null) => (entry && hash !== "#/review" ? pages.get(hash, entry) : null) ?? pages.get(hash);

  /** What the reader finds at the end of a step. A frame changes its own page under the same bar. */
  function kept(step: Step): { copy: PageCopy; place: PagePlace | null } {
    if (step.hash === null) return { copy: copyPage(page, true) ?? emptyPage(page), place: null };
    const saved = lastSeen(step.hash, step.key);
    return { copy: saved?.copy ?? emptyPage(page), place: saved?.place ?? null };
  }

  function slide(direction: SwipeDirection, step: Step): Swipe {
    const { copy: target, place: left } = kept(step);
    const width = frame.clientWidth;
    const shade = document.createElement("div");
    shade.className = "page-swipe-shade";
    const back = direction < 0;
    // A page that has not drawn yet moves as the copy that stands over it.
    const standing = cover;
    const live = standing?.node ?? page;
    // Where each stands for a part of the way: the page in front, the page beneath, the shade.
    const place = (part: number) => depth(back ? 1 - part : part, width);
    const front = (part: number) => place(part).front;
    const under = (part: number) => place(part).under;
    const shaded = (part: number) => place(part).shade;
    let at = 0;
    let stands = false;
    function draw(): void {
      shift(back ? live : target.node, front(at));
      shift(back ? target.node : live, under(at));
      shade.style.opacity = String(shaded(at));
    }
    function begin(): void {
      stands = true;
      pauseLinkHover(true);
      frame.dataset.pageSwipe = standing ? "over" : back ? "back" : "forward";
      if (back) layer.prepend(target.node, shade); else layer.append(shade, target.node);
      target.placeScrolls();
      draw();
      originChanged();
    }
    const mine = ++trip;
    // The HTML on the page is pictured where it stands, so the page waits a frame or two before it moves.
    const pictured = standing ? null : pictureFrames(page);
    if (pictured) void pictured.then(() => { if (mine === trip && !stands) begin(); });
    else begin();
    return {
      reach: width,
      draw(part) {
        at = part;
        if (stands) draw();
      },
      end(goes) {
        const end = goes ? 1 : 0;
        turning = goes;
        bound = step;
        // The page that leaves goes on as a copy, so the live page can change behind both. A page
        // that has no copy leaves itself, and changes once it is away.
        let leaving = live;
        const done = () => {
          if (settle !== done) return;
          still(leaving);
          still(target.node);
          rest();
        };
        settle = done;
        void (async () => {
          if (!stands) await pictured;
          if (mine !== trip) return;
          if (!stands) begin();
          if (goes) {
            const copy = standing ?? keep();
            if (!standing && copy) {
              leaving = copy.node;
              if (back) layer.append(leaving); else layer.prepend(leaving);
              copy.placeScrolls();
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
          if (!goes) { await moves; done(); return; }
          // The first frame of the move is on its way before the page's own work starts.
          if (leaving !== page) await nextFrame(); else await moves;
          if (mine !== trip) return;
          setCover(target);
          setReturningPlace(left);
          const from = location.hash;
          if (!await change(step.turn, mine)) return;
          here = entryKey();
          if (step.hash !== null) {
            if (pageAt(from) === pageAt(step.hash)) returnConversation(left);
            arrival.start(left);
          }
          await moves;
          if (step.hash === null && cover === target) setCover(null);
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

  function start(direction: SwipeDirection, step: Step | null): Swipe {
    settle?.();
    if (!step) return nowhere(direction);
    if (step.hash !== null) readAhead(step.hash, lastSeen(step.hash, step.key)?.groups);
    return slide(direction, step);
  }

  /** A step without fingers: a key, an arrow, Close or Esc. */
  function slideTo(direction: SwipeDirection, step: Step): void {
    if (phonePlace.on || !wideLayout.current) { void step.turn(); return; }
    if (turning || swipe) return;
    start(direction, step).end(true);
  }

  const gesture = createSwipeGesture({
    allows() {
      if (turning) return null;
      if (!allowedByMac || !wideLayout.current || frame.closest("[inert]") || layerIsOpen()) return { back: false, forward: false };
      return { back: !room.back, forward: !room.forward };
    },
    begin(direction) {
      swipe = start(direction, stepAt(direction));
      part = 0;
      swipe.draw(0);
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

  function scrolled(scroll: FrameScroll, target: Element | null): void {
    // Something in the frame that can scroll keeps the gesture, and so does something around the frame.
    const around = sidewaysRoom(target);
    room = { back: scroll.room.back || around.back, forward: scroll.room.forward || around.forward };
    // A slide then finds the picture that it needs.
    if (!gesture.swiping && Math.abs(scroll.deltaX) > Math.abs(scroll.deltaY)) void pictureFrames(page, PICTURE_FRESH_MS);
    gesture.wheel({ deltaX: scroll.deltaX, deltaY: scroll.deltaY, time: performance.now() - scroll.age, momentum: scroll.momentum, wheelSteps: scroll.wheelSteps });
  }
  function wheel(event: WheelEvent): void {
    // A swipe that runs goes on, whatever is under the pointer.
    const scroll = frameScroll(event) ?? (gesture.swiping ? { deltaX: event.deltaX, deltaY: event.deltaY, age: performance.now() - event.timeStamp,
      momentum: (event as WheelEvent & { momentum?: boolean }).momentum === true, wheelSteps: false, room } : null);
    if (scroll) scrolled(scroll, null);
  }
  const lifted = () => gesture.lifted(performance.now());

  /** The page changed. When the reader did that, also in the middle of a swipe, their choice stands
   *  and the swipe is over. The page is still as they left it. */
  const stopChanges = beforePageChange((from, to, back, key) => {
    const left = here;
    here = key;
    if (phonePlace.on || turning && isBound(to, key)) return;
    trip += 1;
    turning = false;
    if (swipe) { swipe = null; gesture.drop(); }
    settle?.();
    if (!arrival.pending && !cover) pages.save(from, left);
    arrival.cancel();
    uncover();
    // Review restores its live card. A saved deck can hide a message that arrived while away.
    const destination = pageAt(to);
    const saved = lastSeen(to, back ? key : null);
    if (destination === pageAt(from) && back && saved) returnConversation(saved.place);
    if (destination === "review" || destination === pageAt(from) || blockScroll.request) return;
    if (!saved) return;
    const { copy, place } = saved;
    arrival.start(back ? place : { ...place, conversation: null });
    if (!copy || !back && place.conversation?.state === "opened") return;
    const mine = trip;
    requestAnimationFrame(() => {
      if (mine !== trip || !arrival.pending || swipe || !pageLoads(page, back && place.conversation?.state === "opened")) return;
      setCover(copy);
      layer.append(copy.node);
      copy.placeScrolls();
      rest();
    });
  });

  const pressable = (target: EventTarget | null) => target instanceof Element ? target.closest(PRESSABLE) : null;
  /** A link that was renamed since still leads to the same page. */
  const does = (control: Element) => control.getAttribute("href") ?? control.getAttribute("aria-label") ?? control.textContent;

  function copyShows(target: EventTarget | null): boolean {
    const live = pressable(target);
    if (!live || !cover) return false;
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
  let pressed: { does: string | null; x: number; y: number } | null = null;
  function press(event: Event): void {
    if (!event.isTrusted) return;
    if (event.type === "pointerdown") {
      // The page has changed already, and only its slide goes on. A second press on the same arrow ends it and counts.
      const { clientX: x, clientY: y } = event as PointerEvent, button = pressable(event.target);
      const again = button && pressed && does(button) === pressed.does && Math.hypot(x - pressed.x, y - pressed.y) < PRESS_SLACK_PX;
      if (settle && again && !swipe && !turning) settle();
      pressed = button && { does: does(button), x, y };
      if (cover && !settle && !swipe && copyShows(event.target)) uncover();
      pressIgnored = layer.childElementCount > 0 || settle !== null;
    }
    if (!pressIgnored) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  /** The click comes with the release, in the same task. */
  function released(): void {
    setTimeout(() => { pressIgnored = false; });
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
  const stopSlides = slidesPages(slideTo);
  window.addEventListener("keydown", stepKey);
  const ahead = (event: Event) => {
    const leads = event.type === "pointerdown" || (event.type === "keydown" ? !isTextBox(event.target) : event.target instanceof Element && event.target.closest(PRESSABLE));
    if (leads) void pictureFrames(page, PICTURE_FRESH_MS);
  };
  for (const kind of LEADS_AWAY) window.addEventListener(kind, ahead, { capture: true, passive: true });
  for (const kind of PRESSES) frame.addEventListener(kind, press, { capture: true });
  for (const kind of RELEASES) window.addEventListener(kind, released, { capture: true });
  scrollInFrame = scrolled;
  return () => {
    trip += 1;
    arrival.cancel();
    uncover();
    stopScrollEnd?.();
    stopChanges();
    for (const kind of PRESSES) frame.removeEventListener(kind, press, { capture: true });
    for (const kind of RELEASES) window.removeEventListener(kind, released, { capture: true });
    window.removeEventListener("focus", readSetting);
    window.removeEventListener("blur", lifted);
    window.removeEventListener("wheel", wheel);
    window.removeEventListener("keydown", stepKey);
    for (const kind of LEADS_AWAY) window.removeEventListener(kind, ahead, { capture: true });
    stopSlides();
    scrollInFrame = null;
  };
}
