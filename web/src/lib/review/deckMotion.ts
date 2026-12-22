import type { TransitionConfig } from "svelte/transition";
import { viewerFades } from "../artifactViewer.svelte";
import { move, valueNow } from "../motion/engine";
import { untilMoved } from "../motion/presence";
import { TIMINGS, timingProgress } from "../motion/timings";

export const DECK_CONTEXT = Symbol("review-deck");

export const ARRIVAL_DELAY_MS = 60;

export const FINAL_VIEW = "final";

const GAP_DELAY_MS = TIMINGS.state.duration * 1000;

export interface DeckTokens {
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

export function readDeckTokens(element: Element): DeckTokens {
  const style = getComputedStyle(element);
  return {
    distance: lengthToken(style, "--space-6"),
    layerRise: lengthToken(style, "--space-5"),
    fade: durationToken(style, "--motion-fast")
  };
}

export function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const LEAVING = "data-deck-leaving";

function pin(node: HTMLElement, stood: Stood, resetScroll: boolean): void {
  const { onScreen, contentTop } = stood;
  node.setAttribute(LEAVING, "");
  node.setAttribute("aria-hidden", "true");
  node.style.position = "absolute";
  node.style.margin = "0";
  node.style.pointerEvents = "none";
  if (resetScroll) {
    const scroller = node.closest<HTMLElement>("[data-deck-scroll]");
    if (scroller) scroller.scrollTop = 0;
  }
  const holder = (node.offsetParent as HTMLElement | null) ?? document.documentElement;
  const holderBox = holder.getBoundingClientRect();
  node.style.left = `${onScreen.left - holderBox.left - holder.clientLeft + holder.scrollLeft}px`;
  const top = onScreen.top - holderBox.top - holder.clientTop + holder.scrollTop;
  node.style.top = `${top}px`;
  node.style.width = `${onScreen.width}px`;
  node.style.height = `${onScreen.height}px`;
  // A margin that ran out through the element's top edge now stays inside it, which would push
  // the content down. The content is what must stay where it stood.
  const now = node.firstElementChild?.getBoundingClientRect().top;
  if (contentTop !== null && now !== undefined && Math.abs(now - contentTop) > 0.01) {
    node.style.top = `${top + contentTop - now}px`;
  }
  // The page can change the offset parent's box in this same render, after the card was pinned.
  // Once the render has settled and before it paints, put the card back where it stood.
  queueMicrotask(() => {
    if (!node.isConnected) return;
    const content = node.firstElementChild?.getBoundingClientRect().top;
    const dx = onScreen.left - node.getBoundingClientRect().left + valueNow(node, "x");
    const dy = contentTop !== null && content !== undefined ? contentTop - content : onScreen.top - node.getBoundingClientRect().top;
    if (Math.abs(dx) > 0.01) node.style.left = `${parseFloat(node.style.left) + dx}px`;
    if (Math.abs(dy) > 0.01) node.style.top = `${parseFloat(node.style.top) + dy}px`;
  });
}

interface Stood {
  onScreen: DOMRect;
  contentTop: number | null;
}

function standing(node: HTMLElement): Stood {
  return { onScreen: node.getBoundingClientRect(), contentTop: node.firstElementChild?.getBoundingClientRect().top ?? null };
}

function itemStanding(node: HTMLElement): Stood {
  const stood = standing(node);
  stood.onScreen.x -= valueNow(node, "x");
  return stood;
}

export class Deck {
  hadPrevious = false;
  covering = false;
  layerExit: "drop" | "left" = "drop";

  #view: string | null = null;
  #leaving: { node: HTMLElement; stood: Stood } | null = null;

  beforeChange(view: string, itemNode: HTMLElement | null): void {
    if (view === this.#view) return;
    const previous = this.#view;
    this.#view = view;
    this.hadPrevious = previous !== null;
    this.#leaving = previous !== null && itemNode ? { node: itemNode, stood: itemStanding(itemNode) } : null;
  }

  stood(node: HTMLElement): Stood {
    return this.#leaving?.node === node ? this.#leaving.stood : itemStanding(node);
  }
}

type DeckParams = { deck: Deck };

export function deckItemOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  const tokens = readDeckTokens(node);
  pin(node, deck.stood(node), true);
  if (deck.covering) node.style.visibility = "hidden";
  if (reducedMotion()) return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  return untilMoved(node, move(node, { x: -tokens.distance, opacity: 0 }, "move", { hold: true }));
}

export function deckItemIn(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  if (!deck.hadPrevious) return { duration: 0 };
  const tokens = readDeckTokens(node);
  if (reducedMotion()) return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  return { duration: move(node, { x: 0, opacity: 1 }, "move", { from: { x: tokens.distance, opacity: 0 }, delay: ARRIVAL_DELAY_MS }).duration };
}

export function deckPartOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  if (deck.covering) return { duration: 0 };
  const tokens = readDeckTokens(node);
  if (reducedMotion()) {
    pin(node, standing(node), false);
    return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  }
  const followers: HTMLElement[] = [];
  for (let next = node.nextElementSibling; next; next = next.nextElementSibling) followers.push(next as HTMLElement);
  const stood = standing(node);
  const before = followers[0]?.getBoundingClientRect().top ?? 0;
  pin(node, stood, false);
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

export function deckLayerOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  if (viewerFades()) return { duration: 0 };
  node.setAttribute(LEAVING, "");
  const tokens = readDeckTokens(node);
  const left = deck.layerExit === "left";
  deck.layerExit = "drop";
  if (reducedMotion()) return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  const away = left ? { x: -tokens.distance, opacity: 0 } : { y: tokens.layerRise, opacity: 0 };
  return untilMoved(node, move(node, away, "move", { hold: true }));
}
