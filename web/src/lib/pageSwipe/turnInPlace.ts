/** The two-finger swipe for something inside a page that has pages of its own, such as the weeks of the calendar.
 *  It takes the scroll, so neither the page of the app nor the browser goes back. */
import { desktopBridge } from "../../desktop/bridge";
import { createSwipeGesture, swipeGoes, type SwipeDirection } from "./logic/gesture";
import { createMomentumGuess } from "./logic/momentum";

/** Fingers that rest and then leave send nothing more. Only the Mac app says that they left. */
const REST_MS = 250;

export function turnInPlace(node: HTMLElement, pages: {
  begin: () => void;
  /** From -1, the page before, to 1, the page after. */
  travel: (part: number) => void;
  /** 0 goes back to the page that was there. */
  end: (to: SwipeDirection | 0) => void;
}): () => void {
  const bridge = desktopBridge(), runsOn = createMomentumGuess();
  let direction: SwipeDirection = 1, part = 0, rest: ReturnType<typeof setTimeout> | undefined;
  const gesture = createSwipeGesture({
    allows: () => ({ back: true, forward: true }),
    begin(way) { direction = way; part = 0; pages.begin(); },
    travel(px) { part = Math.min(1, px / Math.max(1, node.clientWidth)); pages.travel(part * direction); },
    lift(speed) { pages.end(swipeGoes(part, speed) ? direction : 0); },
  });
  const lifted = () => { clearTimeout(rest); gesture.lifted(performance.now()); };
  function wheel(event: WheelEvent): void {
    // Ctrl is a pinch.
    if (event.ctrlKey) return;
    const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY), marked = (event as WheelEvent & { momentum?: boolean }).momentum;
    if (sideways || gesture.swiping) event.preventDefault();
    const steps = (event as WheelEvent & { wheelDeltaX?: number }).wheelDeltaX ?? 0;
    const momentum = marked ?? runsOn(sideways ? event.deltaX : event.deltaY, event.timeStamp);
    gesture.wheel({ deltaX: event.deltaX, deltaY: event.deltaY, time: event.timeStamp, momentum, wheelSteps: marked !== undefined && steps !== 0 && steps % 120 === 0 });
    clearTimeout(rest);
    if (gesture.swiping && !bridge?.onScrollEnd) rest = setTimeout(lifted, REST_MS);
  }
  const stopScrollEnd = bridge?.onScrollEnd?.(lifted);
  node.addEventListener("wheel", wheel, { passive: false });
  window.addEventListener("blur", lifted);
  return () => {
    clearTimeout(rest);
    stopScrollEnd?.();
    node.removeEventListener("wheel", wheel);
    window.removeEventListener("blur", lifted);
  };
}
