/** The two-finger swipe for something inside a page that has pages of its own, such as the weeks of the calendar.
 *  It takes the scroll, so neither the page of the app nor the browser goes back. */
import { createSwipeGesture, swipeGoes, type SwipeDirection } from "./logic/gesture";
import { createMomentumGuess } from "./logic/momentum";

/** Fingers that rest and then leave send nothing more, so a rest ends the swipe. The Mac app says when a scroll
 *  ends, but Chromium has no scroll that could end when the page takes it, as it does here. */
const REST_MS = 250;

export function turnInPlace(node: HTMLElement, pages: {
  /** Gives where the page stands: 0 at rest, and more or less if the last turn still runs. */
  begin: () => number;
  /** From -1, the page before, to 1, the page after. */
  travel: (place: number) => void;
  /** 0 goes back to the page that was there. */
  end: (to: SwipeDirection | 0) => void;
}): () => void {
  const runsOn = createMomentumGuess();
  let direction: SwipeDirection = 1, from = 0, place = 0, rest: ReturnType<typeof setTimeout> | undefined;
  const gesture = createSwipeGesture({
    allows: () => ({ back: true, forward: true }),
    begin(way) { direction = way; place = from = pages.begin(); },
    travel(px) { place = Math.max(-1, Math.min(1, from + px / Math.max(1, node.clientWidth) * direction)); pages.travel(place); },
    lift(speed) { pages.end(swipeGoes(place * direction, speed) ? direction : 0); },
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
    if (gesture.swiping) rest = setTimeout(lifted, REST_MS);
  }
  node.addEventListener("wheel", wheel, { passive: false });
  window.addEventListener("blur", lifted);
  return () => {
    clearTimeout(rest);
    node.removeEventListener("wheel", wheel);
    window.removeEventListener("blur", lifted);
  };
}
