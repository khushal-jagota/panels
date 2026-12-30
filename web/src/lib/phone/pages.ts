/** The pages of a phone, as they come and go. A page comes in over a copy of the page that it leaves,
 *  and goes off a copy of the page under it. The live page draws behind that copy, which then leaves,
 *  so a page that comes back never shows a placeholder. */
import { move, release } from "../motion/engine";
import { viewAt } from "../pageSwipe/pageAddress";
import { blockScroll } from "../pageKit/blockScroll.svelte";
import { copyPage, type PageCopy } from "../pageSwipe/pageCopies";
import { ARRIVAL_WAIT_MS, PAGES_KEPT, PLACE_WAIT_MS } from "../pageSwipe/config";
import { depth } from "../pageSwipe/logic/depth";
import { pageEnters, pageLoads } from "../pageSwipe/pageState";
import { pageCover, pageScroll, placeOf, setReturningPlace, type PagePlace } from "../pageSwipe/pagePlace.svelte";
import { listenForUserScroll } from "../workspaceRailInteraction";
import { FADE_MS, SAME_ARRIVAL_MS } from "./config";
import type { Moved } from "./drag";
import { lessMotion } from "./sidebar";
import type { PhoneMove, PhonePlace } from "../pageMove/phoneHistory";

type Kept = { hash: string; place: PagePlace; copy: PageCopy | null };
/** An entry of the history, by its number and its address. */
type Entry = Pick<PhonePlace, "n" | "hash">;

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

function ground(): PageCopy {
  const node = document.createElement("div");
  node.className = "phone-page-ground";
  return { node, placeScrolls: () => {} };
}

export function createPhonePages({ frame, page, layer, isPushed, copyStands }: {
  frame: HTMLElement; page: HTMLElement; layer: HTMLElement;
  isPushed: (place: PhonePlace) => boolean;
  /** Whether a page still opens as its copy shows it. */
  copyStands: (hash: string) => boolean;
}) {
  const kept = new Map<number, Kept>();
  /** Where the reader left each page, for a link that leads to it again. */
  const lastPlaces = new Map<string, PagePlace>();
  let cover: PageCopy | null = null;
  let turn = 0;
  let arrival = 0;
  let cameAt = 0;
  /** A page that the finger took off is already on its way. */
  let carried = false;
  /** The drag that holds the page. A page that changes under the finger takes it away. */
  let held = 0;
  let settle: (() => void) | null = null;

  const shift = (node: HTMLElement, x: number) => { node.style.transform = `translate3d(${x}px, 0, 0)`; };
  function still(node: HTMLElement): void {
    release(node);
    node.style.removeProperty("transform");
    node.style.removeProperty("opacity");
  }

  /** The page alone, or under the copy that waits for it. */
  function rest(): void {
    settle = null;
    frame.removeAttribute("data-phone-page-moves");
    for (const node of [...layer.children]) if (node !== cover?.node) node.remove();
    if (cover) { still(cover.node); frame.dataset.pageSwipe = "over"; }
    else frame.removeAttribute("data-page-swipe");
    still(page);
  }
  function setCover(copy: PageCopy | null): void {
    cover = copy;
    pageCover.up = copy !== null;
  }
  function uncover(): void {
    setCover(null);
    if (!settle) rest();
  }
  function finish(): void {
    turn += 1;
    settle?.();
  }

  function keep(place: PhonePlace): PageCopy | null {
    // A page that has not drawn yet stands as its copy.
    if (cover) return cover;
    const copy = copyPage(page, true);
    const stands = placeOf(page), view = viewAt(place.hash);
    kept.delete(place.n);
    kept.set(place.n, { hash: place.hash, place: stands, copy });
    lastPlaces.delete(view);
    lastPlaces.set(view, { ...stands, conversation: null });
    if (lastPlaces.size > PAGES_KEPT) lastPlaces.delete(lastPlaces.keys().next().value!);
    if (kept.size > PAGES_KEPT) kept.delete(kept.keys().next().value!);
    return copy;
  }
  function keptAt(place: Entry): Kept | null {
    const found = kept.get(place.n);
    return found?.hash === place.hash ? found : null;
  }
  const placeLeft = (hash: string) => blockScroll.request ? null : lastPlaces.get(viewAt(hash)) ?? null;
  const copyAt = (place: Entry) => copyStands(place.hash) ? keptAt(place)?.copy ?? null : null;

  function shadeOver(): HTMLElement {
    const shade = document.createElement("div");
    shade.className = "page-swipe-shade";
    return shade;
  }

  /** Moves the page in front and the one under it from one part of the way to another. `part` is how
   *  far the page in front has gone. */
  function slide(front: HTMLElement, under: HTMLElement | null, shade: HTMLElement, from: number, to: number): Promise<unknown> {
    const width = frame.clientWidth, a = depth(1 - from, width), b = depth(1 - to, width);
    if (lessMotion()) {
      still(front);
      shade.style.opacity = "0";
      return front.animate([{ opacity: 1 - from }, { opacity: 1 - to }], { duration: FADE_MS, fill: to ? "forwards" : "none" }).finished.catch(() => {});
    }
    return Promise.all([
      move(front, { x: b.front }, "move", { from: { x: a.front }, hold: true }).finished,
      under && move(under, { x: b.under }, "move", { from: { x: a.under }, hold: true }).finished,
      move(shade, { opacity: b.shade }, "move", { from: { opacity: a.shade }, hold: true }).finished,
    ]);
  }

  function ends(moves: Promise<unknown>): void {
    const mine = ++turn;
    settle = rest;
    frame.toggleAttribute("data-phone-page-moves", true);
    void moves.then(() => { if (mine === turn) settle?.(); });
  }

  /** The live page comes in from the side, over `left`. */
  function comeIn(left: PageCopy): void {
    const shade = shadeOver();
    frame.dataset.pageSwipe = "back";
    layer.append(left.node, shade);
    left.placeScrolls();
    ends(slide(page, left.node, shade, 1, 0));
  }

  /** `left` goes off to the side. The live page draws under it, behind the cover when there is one. */
  function goOff(left: HTMLElement, from: number, shade = shadeOver()): Promise<unknown> {
    frame.dataset.pageSwipe = "over";
    layer.append(shade, left);
    return slide(left, cover?.node ?? null, shade, from, 1);
  }

  /** Follows a page that came back until it has drawn: it goes to its old place, and its copy leaves. */
  async function arrive(place: PagePlace | null): Promise<void> {
    const mine = ++arrival;
    const start = performance.now();
    let to = place;
    setReturningPlace(place);
    const stopScroll = listenForUserScroll(window, () => { to = null; });
    for (let quiet = 0; mine === arrival && (to || cover);) {
      await nextFrame();
      if (mine !== arrival) break;
      const waited = performance.now() - start;
      quiet = !pageLoads(page) && !pageEnters(page) ? quiet + 1 : 0;
      const scroll = to && pageScroll(page);
      if (to && scroll) {
        const most = scroll.scrollHeight - scroll.clientHeight;
        if (quiet >= 2 || most >= to.scroll) scroll.scrollTop = Math.min(most, to.scroll);
      }
      if (quiet >= 2 || waited > PLACE_WAIT_MS) to = null;
      if (cover && !settle && (!to || waited > ARRIVAL_WAIT_MS)) uncover();
    }
    stopScroll();
    if (mine === arrival) setReturningPlace(null);
  }

  function forgetArrival(): void {
    arrival += 1;
    setReturningPlace(null);
  }

  return {
    /** Before the page changes. */
    moved(change: PhoneMove): void {
      const { from, to, kind, slides } = change;
      // The page stays as it is under a sheet.
      if (from.hash === to.hash && (from.layer === "sheet" || to.layer === "sheet")) return;
      // The sidebar covers its own changes, and a file fades by itself.
      if (to.layer === "sidebar") { if (from.layer !== "sidebar") keep(from); return; }
      if (kind === "same" && from.layer !== "sidebar") return;
      if (from.layer === "sidebar" && from.hash === to.hash) return;
      held += 1;
      if (carried) {
        carried = false;
        void arrive(keptAt(to)?.place ?? null);
        return;
      }
      finish();
      const samePage = from.hash === to.hash;
      const file = from.layer === "file" && to.layer !== "conversation" || to.layer === "file" && from.layer !== "conversation" || from.hash.split("?")[0] === to.hash.split("?")[0] && !samePage;
      if (file) { keep(from); forgetArrival(); uncover(); return; }
      if (kind === "in") {
        const leaving = from.layer === "sidebar" ? null : keep(from);
        const again = samePage && performance.now() - cameAt < SAME_ARRIVAL_MS;
        cameAt = performance.now();
        setCover(null);
        rest();
        void arrive(samePage || to.layer ? null : placeLeft(to.hash));
        if (leaving && slides && !again && (to.layer === "conversation" || isPushed(to))) comeIn(leaving);
        return;
      }
      if (kind === "same") { uncover(); void arrive(placeLeft(to.hash)); return; }
      const back = keptAt(to);
      const left = slides ? keep(from) : null;
      kept.delete(from.n);
      setCover(null);
      rest();
      const copy = copyAt(to) ?? (left ? ground() : null);
      if (copy) {
        setCover(copy);
        layer.append(copy.node);
        copy.placeScrolls();
        frame.dataset.pageSwipe = "over";
      }
      if (left) ends(goOff(left.node, 0));
      if (left) left.placeScrolls();
      void arrive(back?.place ?? null);
    },
    /** The finger takes the page off. `to` is the page under it, and `leave` goes there. */
    drag(at: PhonePlace, to: Entry | null, leave: () => void): Moved {
      finish();
      setCover(null);
      rest();
      const mine = ++held;
      const under = (to && copyAt(to)) ?? ground();
      const shade = shadeOver();
      const width = frame.clientWidth;
      frame.dataset.pageSwipe = "back";
      layer.append(under.node, shade);
      under.placeScrolls();
      const draw = (part: number) => {
        if (mine !== held) return;
        const stand = depth(1 - part, width);
        shift(page, stand.front);
        shift(under.node, stand.under);
        shade.style.opacity = String(stand.shade);
      };
      draw(0);
      return {
        reach: width, at: 0, draw,
        end(part, goes) {
          if (mine !== held) return;
          if (!goes) { ends(slide(page, under.node, shade, part, 0)); return; }
          const left = keep(at);
          const go = () => {
            carried = true;
            leave();
            // A step that the browser drops leaves the page as it is.
            setTimeout(() => { if (carried) { carried = false; uncover(); rest(); } }, 1000);
          };
          if (!left) {
            const leaving = ++turn;
            settle = rest;
            void slide(page, under.node, shade, part, 1).then(() => {
              if (leaving !== turn) return;
              setCover(under);
              rest();
              go();
            });
            return;
          }
          setCover(under);
          ends(goOff(left.node, part, shade));
          left.placeScrolls();
          still(page);
          go();
        },
      };
    },
    destroy(): void {
      forgetArrival();
      turn += 1;
      setCover(null);
      rest();
      kept.clear();
      lastPlaces.clear();
    },
  };
}
