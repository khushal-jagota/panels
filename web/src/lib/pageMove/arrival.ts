import { groupsOn, type GroupVisit } from "../groupsLeft";
import { tick } from "svelte";
import { ARRIVAL_WAIT_MS, PAGES_KEPT, PLACE_WAIT_MS } from "../pageSwipe/config";
import { copyPage, type PageCopy } from "../pageSwipe/pageCopies";
import { pageAt, viewAt } from "../pageSwipe/pageAddress";
import { pageScroll, placeOf, setReturningPlace, type PagePlace } from "../pageSwipe/pagePlace.svelte";
import { pageLoads } from "../pageSwipe/pageState";
import { listenForUserScroll } from "../workspaceRailInteraction";

// A transform changes the origin of fixed HTML without resizing its slot.
export function originChanged(): void {
  window.dispatchEvent(new Event("page-swipe-origin"));
}

type Saved = { groups?: GroupVisit; hash: string; place: PagePlace; copy: PageCopy | null };
const stores = new WeakMap<HTMLElement, Map<string | number, Saved>>();

/** The pages that the reader left. Each step of the window's history keeps its own, so Back to one of two
 *  visits of the same page finds the right one. */
export function keptPages(page: HTMLElement, stands: (hash: string, groups?: GroupVisit) => boolean) {
  const pages = stores.get(page) ?? new Map<string | number, Saved>();
  stores.set(page, pages);
  return {
    save(hash: string, entry: string | number = viewAt(hash)) {
      const copy = copyPage(page);
      pages.delete(entry);
      pages.set(entry, { hash, groups: groupsOn(pageAt(hash)), copy, place: placeOf(page) });
      if (pages.size > PAGES_KEPT) pages.delete(pages.keys().next().value!);
      return copy;
    },
    get(hash: string, entry?: string | number): Saved | null {
      const key = viewAt(hash);
      const saved = entry === undefined ? [...pages.values()].reverse().find(item => viewAt(item.hash) === key) : pages.get(entry);
      if (!saved || entry !== undefined && saved.hash !== hash) return null;
      // A link can reuse the page scroll, but the copy shows another visit’s groups.
      if (saved.groups && entry === undefined) return { hash, place: saved.place, copy: null };
      if (saved.copy && !stands(hash, saved.groups)) saved.copy = null;
      return saved;
    },
    forget(entry: number) { pages.delete(entry); },
  };
}

/** A mounted target can replace a pending page position, never race it. One that only waits for the page, and
 *  scrolls nothing, leaves the others alone. */
let stopPlacement: (() => void) | null = null;
function place(root: HTMLElement, apply: (last: boolean) => boolean, finish: () => void, scrolls = true) {
  if (scrolls) stopPlacement?.();
  let frame = 0;
  let ended = false;
  const stop = () => {
    if (ended) return;
    ended = true;
    if (stopPlacement === stop) stopPlacement = null;
    observer.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(deadline);
    unlisten();
    root.removeEventListener("pointerdown", stop);
    finish();
  };
  if (scrolls) stopPlacement = stop;
  const check = () => {
    frame = 0;
    if (!ended && apply(false)) stop();
  };
  const observer = new MutationObserver(() => { frame ||= requestAnimationFrame(check); });
  observer.observe(root, { subtree: true, childList: true, attributes: true,
    attributeFilter: ["aria-busy", "data-page-body-waiting", "data-review-loaded", "data-conversation-dock-state", "data-rest-measured", "data-artifact-waiting", "data-file-ready"] });
  const unlisten = listenForUserScroll(window, event => {
    if (event.type === "wheel") {
      const wheel = event as WheelEvent & { momentum?: boolean };
      if (wheel.momentum || Math.abs(wheel.deltaY) <= Math.abs(wheel.deltaX)) return;
    }
    stop();
  });
  root.addEventListener("pointerdown", stop);
  const deadline = setTimeout(() => {
    if (ended) return;
    apply(true);
    stop();
  }, PLACE_WAIT_MS);
  void tick().then(check);
  return stop;
}

function restore(scroll: Element | null, top: number, loading: boolean): boolean {
  if (!scroll) return !loading;
  // The browser clamps a finished page. Only a pending positive offset needs a size check.
  if (!loading || top > 0 && scroll.scrollHeight - scroll.clientHeight >= top) scroll.scrollTop = top;
  return !loading;
}

export function placeReview(root: HTMLElement, top: number) {
  const active = () => root.querySelector("[data-deck-place]:not(:has([data-deck-leaving])) [data-deck-scroll]");
  const stop = top ? place(root, last => {
    const card = active();
    return restore(card, top, !last && (!card || !!card.querySelector("[aria-busy='true'], [data-review-loaded='false']")));
  }, () => {}) : null;
  // Leaving a short card again must not replace the target with a clamped position.
  return { stop, read: () => stop && stopPlacement === stop ? top : active()?.scrollTop ?? 0 };
}

export function scrollToBlock(root: HTMLElement, id: string, done: () => void) {
  return place(root, () => {
    const block = root.querySelector(`[data-block-id="${CSS.escape(id)}"]`);
    block?.scrollIntoView({ block: "start", behavior: "smooth" });
    return !!block || !pageLoads(root);
  }, done);
}

export function createArrival(page: HTMLElement, uncover: () => void) {
  let stop: (() => void) | null = null;
  let revision = 0;
  function cancel() {
    revision++;
    stop?.();
    stop = null;
    setReturningPlace(null);
  }
  function start(target: PagePlace | null) {
    cancel();
    const mine = revision;
    setReturningPlace(target);
    const limit = setTimeout(uncover, ARRIVAL_WAIT_MS);
    stop = place(page, last => {
      if (!target) return !pageLoads(page);
      // Place what fits now. The preview can still change the bottom of the document.
      const loading = !last && pageLoads(page, target.conversation?.state === "opened");
      if (!restore(pageScroll(page), target.scroll, loading)) return false;
      return last || !target.scroll || target.conversation?.state !== "rest" ||
        !page.querySelector(".conversation-layer [data-conversation-state='rest']:not([data-rest-measured])");
    }, () => {
      clearTimeout(limit);
      if (revision !== mine) return;
      stop = null;
      setReturningPlace(null);
      uncover();
    }, pageAt(location.hash) !== "review"); // Review places its card itself.
  }
  return { start, cancel, get pending() { return !!stop; } };
}

export async function showReviewPart(screen: HTMLElement, id: string): Promise<void> {
  stopPlacement?.();
  await tick();
  if (!screen.isConnected) return;
  const scroll = screen.querySelector("[data-deck-item]:not([data-deck-leaving]) [data-deck-scroll], [data-deck-scroll]:has([data-deck-item]:not([data-deck-leaving]))");
  const parts = "[data-deck-part]:not([data-deck-leaving])";
  const part = [...screen.querySelectorAll<HTMLElement>(parts)].find(each => each.dataset.deckPart === id);
  if (scroll && part) scroll.scrollTop = part === part.parentElement?.querySelector(parts) ? 0
    : scroll.scrollTop + part.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16;
}
