import type { TransitionConfig } from "svelte/transition";
import { viewerFades } from "../artifactViewer.svelte";
import { move, valueNow } from "../motion/engine";
import { untilMoved } from "../motion/presence";
import { MAKE_ROOM_MS, TIMINGS, timingProgress } from "../motion/timings";
import { depth } from "../pageSwipe/logic/depth";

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
}

type DeckParams = { deck: Deck };

export function deckItemOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  leaves(node);
  // Under an artifact the old card is never seen again, only the artifact leaving.
  if (deck.covering) node.style.visibility = "hidden";
  if (reducedMotion()) return { duration: readDeckTokens(node).fade, css: (t) => `opacity:${t}` };
  return goUnder(node, node.closest<HTMLElement>("[data-deck-place]")!);
}

export function deckItemIn(node: HTMLElement): TransitionConfig {
  if (reducedMotion()) return { duration: readDeckTokens(node).fade, css: (t) => `opacity:${t}` };
  // The owner's name passes the actions that keep still, so it shows once it is clear of them.
  const place = node.querySelector("[data-review-place]");
  if (place) move(place, { opacity: 1 }, "state", { from: { opacity: 0 }, delay: MAKE_ROOM_MS });
  return { duration: move(node, { x: 0 }, "move", { from: { x: depth(0, node.clientWidth).front } }).duration };
}

export function deckPartOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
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
    for (const follower of followers) move(follower, { y: 0 }, "move", { from: { y: closed + valueNow(follower, "y") }, delay: GAP_DELAY_MS });
  }
  return untilMoved(node, move(node, { x: -tokens.distance, opacity: 0 }, "move", { hold: true }));
}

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
  if (viewerFades()) return { duration: 0 };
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
