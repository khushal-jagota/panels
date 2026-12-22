import { timingProgress } from "./timings";

const turns = new WeakMap<HTMLElement, number>();

/** Keeps a row at its place on the screen while things fold around it: the page scrolls by what they
 *  take. The row goes from `from` to `to`, as distances from the top of the window. */
export function holdPlace(row: HTMLElement, scroller: HTMLElement, from: number, to: number): void {
  const turn = (turns.get(scroller) ?? 0) + 1;
  turns.set(scroller, turn);
  const { duration, easing } = timingProgress("move");
  const start = performance.now();
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // The browser must not hold a place of its own at the same time.
  scroller.style.overflowAnchor = "none";
  let last = false;
  const follow = () => {
    if (turns.get(scroller) !== turn) return;
    const past = performance.now() - start;
    const done = calm || past >= duration;
    if (row.isConnected) scroller.scrollTop += row.getBoundingClientRect().top - (from + (to - from) * (done ? 1 : easing(past / duration)));
    // The folds end on the frame after this one.
    if (last || !row.isConnected) scroller.style.overflowAnchor = "";
    else { last = done; requestAnimationFrame(follow); }
  };
  follow();
}
