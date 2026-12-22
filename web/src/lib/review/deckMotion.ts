import type { TransitionConfig } from "svelte/transition";
import { viewerFades } from "../artifactViewer.svelte";
import { move, valueNow } from "../motion/engine";
import { untilMoved } from "../motion/presence";
import { MAKE_ROOM_MS, TIMINGS, timingProgress } from "../motion/timings";
import { depth } from "../pageSwipe/logic/depth";

/** The review page's deck.
 *
 * Each item is a whole page, and one follows another with the move of the page swipe (Depth, in
 * lib/pageSwipe), forward: the next page comes from the right and covers the last one, which moves
 * under it at a slower pace. Every change goes this way, including the one from the final screen.
 * On a phone the artifact is a layer on the vertical axis: it rises to open and drops to close.
 * Wider, it fades.
 *
 * Every move runs on the move timing (lib/motion), from the press. Nothing waits for the last
 * page to arrive.
 */

/** The key a page gives its deck under, so the cards inside it can take part in its moves. */
export const DECK_CONTEXT = Symbol("review-deck");

/** The view key of the final screen. Every other key is an item's own. */
export const FINAL_VIEW = "final";

/** The rest of a card waits this long after a part starts to leave before it closes the gap. */
const GAP_DELAY_MS = TIMINGS.state.duration * 1000;

interface DeckTokens {
  /** How far a decided part of a card travels. */
  distance: number;
  /** How far the artifact layer travels. */
  layerRise: number;
  /** The one fade that stands in for every move when the reader asks for less motion. */
  fade: number;
}

function lengthToken(style: CSSStyleDeclaration, name: string): number {
  return parseFloat(style.getPropertyValue(name)) || 0;
}

function durationToken(style: CSSStyleDeclaration, name: string): number {
  const value = style.getPropertyValue(name).trim();
  return (parseFloat(value) || 0) * (value.endsWith("ms") ? 1 : 1000);
}

/** The tokens in force where the element is drawn, including any override above it. */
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

/** Hold a leaving part exactly where it stands on the screen, at the size it has.
 *
 *  The element stays the part it is: same node, same parents, so every rule that styles it
 *  still applies. It only stops taking part in the layout. */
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

/** The page goes under the one that covers it. `moved` is the page, or what holds its place. */
function goUnder(page: HTMLElement, moved: HTMLElement): TransitionConfig {
  const end = depth(1, page.clientWidth);
  const shade = document.createElement("div");
  shade.className = "page-swipe-shade";
  page.append(shade);
  move(shade, { opacity: end.shade }, "move", { from: { opacity: 0 }, hold: true });
  return untilMoved(page, move(moved, { x: end.under }, "move", { hold: true }));
}

/** What the page and the moves of its deck both know. */
export class Deck {
  /** True from when the artifact layer starts to rise until it starts to leave. */
  covering = false;
  /** How the artifact layer leaves: it drops, or it goes under the next item like a card. */
  layerExit: "drop" | "under" = "drop";
}

type DeckParams = { deck: Deck };

/** An item leaves: it goes under the next one, scrolled as it was. Its place moves (ReviewDeck), so
 *  an arrival that still runs goes on to its end. */
export function deckItemOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  leaves(node);
  // Under an artifact the old card is never seen again, only the artifact leaving.
  if (deck.covering) node.style.visibility = "hidden";
  if (reducedMotion()) return { duration: readDeckTokens(node).fade, css: (t) => `opacity:${t}` };
  return goUnder(node, node.closest<HTMLElement>("[data-deck-place]")!);
}

/** The next item covers it. The title and every ready part show at once, and a slower part
 *  fills its own region. */
export function deckItemIn(node: HTMLElement): TransitionConfig {
  if (reducedMotion()) return { duration: readDeckTokens(node).fade, css: (t) => `opacity:${t}` };
  // The owner's name passes the actions that keep still, so it shows once it is clear of them.
  const place = node.querySelector("[data-review-place]");
  if (place) move(place, { opacity: 1 }, "state", { from: { opacity: 0 }, delay: MAKE_ROOM_MS });
  return { duration: move(node, { x: 0 }, "move", { from: { x: depth(0, node.clientWidth).front } }).duration };
}

/** One part of a mixed Ticket leaves left and the rest of the card closes the gap.
 *
 *  The part is pinned where it stood, so what follows it is at once where it will end.
 *  Each follower then starts at its old place and glides up once the part has gone. */
export function deckPartOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  // A part decided under an artifact is already gone from the card when the layer drops.
  if (deck.covering) return { duration: 0 };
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
    // A follower still gliding from an earlier part keeps the rest of that glide.
    for (const follower of followers) move(follower, { y: 0 }, "move", { from: { y: closed + valueNow(follower, "y") }, delay: GAP_DELAY_MS });
  }
  return untilMoved(node, move(node, { x: -tokens.distance, opacity: 0 }, "move", { hold: true }));
}

/** What belongs to a part but stands outside it, such as the request for a recap that only a
 *  card with messages carries. It closes its own space once the part has left, so the card
 *  below it glides up with the rest instead of jumping. */
export function deckGapOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  if (deck.covering || reducedMotion()) return { duration: 0 };
  node.setAttribute(LEAVING, "");
  const style = getComputedStyle(node);
  const height = node.offsetHeight;
  const marginTop = parseFloat(style.marginTop) || 0;
  const marginBottom = parseFloat(style.marginBottom) || 0;
  const { duration, easing } = timingProgress("move");
  return {
    delay: GAP_DELAY_MS,
    duration,
    easing,
    css: (t) => `overflow:hidden;opacity:${t};height:${height * t}px;margin-top:${marginTop * t}px;margin-bottom:${marginBottom * t}px`
  };
}

/** On a phone the artifact layer rises to open. Wider, the viewer fades over the whole window
 *  (see `fadeViewer`), so the layer itself does not move. */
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
  if (viewerFades()) return { duration: 0 };
  // The card and its parts under the file have left by now. What leaves next is seen.
  deck.covering = false;
  node.setAttribute(LEAVING, "");
  const tokens = readDeckTokens(node);
  const under = deck.layerExit === "under";
  deck.layerExit = "drop";
  if (reducedMotion()) return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  if (under) {
    node.style.zIndex = "-1";
    return goUnder(node, node);
  }
  return untilMoved(node, move(node, { y: tokens.layerRise, opacity: 0 }, "move", { hold: true }));
}
