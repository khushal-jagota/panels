/** The one way that a desktop popover or tooltip opens and closes: it fades in as it moves a few
 *  pixels away from what opened it, and it fades out quickly in its place. With reduced motion it
 *  only fades. The phone layout keeps the moves that each menu had. */
import type { TransitionConfig } from "svelte/transition";
import { arrive, leave } from "./presence";
import type { MotionValues } from "./engine";
import { cssTiming, EASE, POPOVER_EXIT_MS } from "./timings";

/** The side of its button that a popover stands on. */
export type PopoverSide = "top" | "bottom" | "left" | "right";

const DESKTOP_POPOVERS = "(hover:hover) and (pointer:fine) and (min-width:721px)";
/** Whether popovers have their desktop look (app.css, "Popovers"). */
export function desktopPopovers(): boolean {
  return window.matchMedia(DESKTOP_POPOVERS).matches;
}

const POPOVER_MOVE_PX = 4;
const TOOLTIP_MOVE_PX = 2;
/** From its button to its place. */
const AWAY: Record<PopoverSide, [x: number, y: number]> = { top: [0, 1], bottom: [0, -1], left: [1, 0], right: [-1, 0] };

const moves = new WeakMap<Element, Animation>();
function play(node: Element, frames: Keyframe[], options: KeyframeAnimationOptions): void {
  moves.get(node)?.cancel();
  moves.set(node, node.animate(frames, { easing: EASE, ...options }));
}

function open(node: Element, side: PopoverSide, distance: number): void {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [x, y] = AWAY[side];
  play(node, [{ opacity: 0, transform: still ? "none" : `translate(${x * distance}px, ${y * distance}px)` }, { opacity: 1, transform: "none" }],
    { duration: cssTiming("state").milliseconds });
}
/** Call once the popover has its place, because only then is its side known. */
export function openPopover(node: HTMLElement, side: PopoverSide): void {
  open(node, side, POPOVER_MOVE_PX);
}
export function openTooltip(node: HTMLElement, side: PopoverSide): void {
  open(node, side, TOOLTIP_MOVE_PX);
}
/** Fade it out from where it stands. Returns how long that takes. */
export function closePopover(node: HTMLElement): number {
  play(node, [{ opacity: getComputedStyle(node).opacity }, { opacity: 0 }], { duration: POPOVER_EXIT_MS, fill: "forwards" });
  return POPOVER_EXIT_MS;
}
/** Drop the move, so that the popover stands still, fully shown. */
export function settlePopover(node: HTMLElement): void {
  moves.get(node)?.cancel();
}

const closing = new WeakSet<Element>();

/** `in:popoverIn`. `floatingPanel` opens the popovers that it places, so it passes no side.
 *  A popover with its own place names its side here. `phone` is the phone layout's move, if any. */
export function popoverIn(node: HTMLElement, { side, phone }: { side?: PopoverSide; phone?: Parameters<typeof arrive>[1] } = {}): () => TransitionConfig {
  return () => {
    if (!desktopPopovers()) return phone ? arrive(node, phone)() : { duration: 0 };
    // Svelte brings the same element back when it is wanted again before it has gone.
    if (closing.delete(node)) { node.style.pointerEvents = ""; settlePopover(node); }
    else if (side) openPopover(node, side);
    return { duration: 0 };
  };
}
/** `out:popoverOut`. A popover that goes takes no more clicks. */
export function popoverOut(node: HTMLElement, { phone }: { phone?: MotionValues } = {}): () => TransitionConfig {
  return () => {
    if (!desktopPopovers()) return phone ? leave(node, { to: phone })() : { duration: 0 };
    closing.add(node);
    node.style.pointerEvents = "none";
    return { duration: closePopover(node) };
  };
}
