import type { TransitionConfig } from "svelte/transition";
import { viewerFades } from "../pageMove/artifactViewer.svelte";
import { tick } from "svelte";
import type { Moved } from "../phone/drag";
import { move, release, runningMove, valueNow } from "../motion/engine";
import { untilMoved } from "../motion/presence";
import { HIDDEN_EXIT_MS, MAKE_ROOM_MS, TIMINGS } from "../motion/timings";
import { depth } from "../pageSwipe/logic/depth";
import { keepControlsStill, slidesIn } from "./pressAim";

export const DECK_CONTEXT = Symbol("review-deck");

export const FINAL_VIEW = "final";

const GAP_DELAY_MS = TIMINGS.state.duration * 1000;

interface DeckTokens {
  distance: number;
  layerRise: number;
  fade: number;
}

function lengthToken(style: CSSStyleDeclaration, name: string): number {
  return parseFloat(style.getPropertyValue(name)) || 0;
}

function durationToken(style: CSSStyleDeclaration, name: string): number {
  const value = style.getPropertyValue(name).trim();
  return (parseFloat(value) || 0) * (value.endsWith("ms") ? 1 : 1000);
}

function readDeckTokens(element: Element): DeckTokens {
  const style = getComputedStyle(element);
  return {
    distance: lengthToken(style, "--space-6"),
    layerRise: lengthToken(style, "--space-5"),
    fade: durationToken(style, "--motion-fast")
  };
}

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const LEAVING = "data-deck-leaving";

function pin(node: HTMLElement): void {
  const stood = node.getBoundingClientRect();
  const contentTop = node.firstElementChild?.getBoundingClientRect().top;
  leaves(node);
  node.style.position = "absolute";
  node.style.margin = "0";
  const holder = (node.offsetParent as HTMLElement | null) ?? document.documentElement;
  const holderBox = holder.getBoundingClientRect();
  node.style.left = `${stood.left - holderBox.left - holder.clientLeft + holder.scrollLeft}px`;
  const top = stood.top - holderBox.top - holder.clientTop + holder.scrollTop;
  node.style.top = `${top}px`;
  node.style.width = `${stood.width}px`;
  node.style.height = `${stood.height}px`;
  // A margin that ran out through the element's top edge now stays inside it, which would push
  // the content down. The content is what must stay where it stood.
  const now = node.firstElementChild?.getBoundingClientRect().top;
  if (contentTop !== undefined && now !== undefined && Math.abs(now - contentTop) > 0.01) {
    node.style.top = `${top + contentTop - now}px`;
  }
}

function leaves(node: HTMLElement): void {
  node.setAttribute(LEAVING, "");
  node.setAttribute("aria-hidden", "true");
  node.style.pointerEvents = "none";
}

function goUnder(page: HTMLElement, moved: HTMLElement): TransitionConfig {
  const end = depth(1, page.clientWidth);
  const shade = document.createElement("div");
  shade.className = "page-swipe-shade";
  page.append(shade);
  move(shade, { opacity: end.shade }, "move", { from: { opacity: 0 }, hold: true });
  return untilMoved(page, move(moved, { x: end.under }, "move", { hold: true }));
}

export class Deck {
  covering = false;
  layerExit: "drop" | "under" = "drop";
  /** How far left a finger took the card that it skips, in px. The next card follows it in. */
  swiped: number | null = null;
  /** The card before comes back: the card in front goes away to the right, and the one before lies under it. */
  back = false;
}

const placeOf = (node: HTMLElement) => node.closest<HTMLElement>("[data-deck-place]")!;
/** At this part of the width, a slow finger skips. */
const SKIP_PART = 0.3;

/** A finger that takes the card to the left. The card returns if `skip` does not make it leave. */
export function swipeCard(card: HTMLElement, deck: Deck, skip: () => void): Moved {
  const place = placeOf(card), width = place.clientWidth;
  const from = 1 + Math.min(0, valueNow(place, "x")) / width;
  const xAt = (part: number) => (part - 1) * width;
  const back = (part: number) => {
    place.style.removeProperty("transform");
    move(place, { x: 0 }, "move", { from: { x: xAt(part) } });
  };
  release(place);
  return {
    reach: width, at: from, middle: 1 - SKIP_PART,
    draw(part) { place.style.transform = `translate3d(${xAt(part)}px, 0, 0)`; },
    end(part, stays) {
      if (stays) { back(part); return; }
      deck.swiped = -xAt(part);
      place.dataset.deckSwiped = "";
      skip();
      void tick().then(() => {
        deck.swiped = null;
        if (card.hasAttribute(LEAVING)) return;
        delete place.dataset.deckSwiped;
        back(part);
      });
    },
  };
}

type DeckParams = { deck: Deck };

export function deckItemOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  leaves(node);
  if (deck.covering) node.style.visibility = "hidden";
  if (reducedMotion()) return { duration: readDeckTokens(node).fade, css: (t) => `opacity:${t}` };
  const place = placeOf(node);
  if (deck.swiped !== null) return untilMoved(node, move(place, { x: -place.clientWidth }, "move", { from: { x: -deck.swiped }, hold: true }));
  if (deck.back) {
    place.style.zIndex = "1";
    return untilMoved(node, move(place, { x: depth(0, place.clientWidth).front }, "move", { hold: true }));
  }
  return goUnder(node, place);
}

/** A card slides to its place. `mover` is the card or its place. */
function slideIn(card: HTMLElement, mover: HTMLElement, from: number): TransitionConfig {
  const { duration } = move(mover, { x: 0 }, "move", { from: { x: from } });
  slidesIn(card, { x: from });
  const running = runningMove(mover);
  if (running) keepControlsStill(card, from, running);
  return { duration };
}

export function deckItemIn(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  if (reducedMotion()) return { duration: readDeckTokens(node).fade, css: (t) => `opacity:${t}` };
  if (deck.swiped !== null) {
    const place = placeOf(node);
    return slideIn(node, place, place.clientWidth - deck.swiped);
  }
  if (deck.back) {
    const start = depth(1, node.clientWidth);
    const shade = document.createElement("div");
    shade.className = "page-swipe-shade";
    node.append(shade);
    void move(shade, { opacity: 0 }, "move", { from: { opacity: start.shade }, hold: true }).finished.then(() => shade.remove());
    return slideIn(node, node, start.under);
  }
  // The owner's name passes the actions that keep still, so it shows once it is clear of them.
  const place = node.querySelector("[data-review-place]");
  if (place) move(place, { opacity: 1 }, "state", { from: { opacity: 0 }, delay: MAKE_ROOM_MS });
  return slideIn(node, node, depth(0, node.clientWidth).front);
}

/** The keys for the parts of one card. A part that comes back while it still leaves must get a new
 *  element: Svelte would take back the leaving one, which stays pinned, unseen and closed to presses. */
export function partSlots(): <T extends { id: string }>(parts: T[]) => (T & { slot: string })[] {
  const times = new Map<string, number>();
  let shown = new Set<string>();
  return (parts) => {
    for (const { id } of parts) if (!shown.has(id)) times.set(id, (times.get(id) ?? 0) + 1);
    shown = new Set(parts.map((part) => part.id));
    return parts.map((part) => ({ ...part, slot: `${part.id}:${times.get(part.id)}` }));
  };
}

export function deckPartOut(node: HTMLElement, { deck, joins }: DeckParams & { joins?: () => boolean }): TransitionConfig {
  if (deck.covering) return { duration: 0 };
  // The messages of this box stand in another box now, so nothing leaves.
  if (joins?.()) {
    pin(node);
    node.style.display = "none";
    return { duration: HIDDEN_EXIT_MS };
  }
  const tokens = readDeckTokens(node);
  if (reducedMotion()) {
    pin(node);
    return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  }
  const followers: HTMLElement[] = [];
  for (let next = node.nextElementSibling; next; next = next.nextElementSibling) followers.push(next as HTMLElement);
  const before = followers[0]?.getBoundingClientRect().top ?? 0;
  pin(node);
  const closed = before - (followers[0]?.getBoundingClientRect().top ?? 0);
  if (closed !== 0) {
    for (const follower of followers) {
      const from = closed + valueNow(follower, "y");
      move(follower, { y: 0 }, "move", { from: { y: from }, delay: GAP_DELAY_MS });
      slidesIn(follower, { y: from }, GAP_DELAY_MS);
    }
  }
  return untilMoved(node, move(node, { x: -tokens.distance, opacity: 0 }, "move", { hold: true }));
}

export function deckLayerIn(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  if (viewerFades()) return { duration: 0 };
  deck.covering = true;
  const tokens = readDeckTokens(node);
  if (reducedMotion()) return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  return { duration: move(node, { y: 0, opacity: 1 }, "move", { from: { y: tokens.layerRise, opacity: 0 } }).duration };
}

/** The artifact layer drops to close. When the decision made inside it finished the item,
 *  it goes under the next item like a card instead. */
export function deckLayerOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  // The card and its parts under the file have left by now. What leaves next is seen. A file that
  // opened on a phone can close on a wide window, so this comes first.
  deck.covering = false;
  const under = deck.layerExit === "under";
  deck.layerExit = "drop";
  if (!under && viewerFades()) return { duration: 0 };
  node.setAttribute(LEAVING, "");
  const tokens = readDeckTokens(node);
  if (reducedMotion()) return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  if (under) {
    node.style.zIndex = "-1";
    return goUnder(node, node);
  }
  return untilMoved(node, move(node, { y: tokens.layerRise, opacity: 0 }, "move", { hold: true }));
}
