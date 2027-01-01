import { EASE, TIMINGS, ease } from "../motion/timings";

/** Nobody can see a new card and press on it faster than this. */
const REACTION_MS = 150;
/** From the aim to the press, a person takes up to about this long. */
const AIM_MS = 300;
const MOVE_MS = TIMINGS.move.duration * 1000;
const CONTROL = "button, a[href], summary, input, [role=button]";
/** Controls that stand side by side. They keep still while their card slides in. */
const STILL = "[data-deck-still]";

/** A hand that holds a mouse still moves it up to about this far, in px. */
const TREMOR_PX = 6;

type Slide = { node: HTMLElement; x: number; y: number; since: number; start: number };
/** Where a mouse went last, and the control that stood there then. */
type Aim = { x: number; y: number; at: number; control: Element | null };

let shownAt = -Infinity;
let slides: Slide[] = [];

/** What stands on the page is new since now. */
export function newOnPage(): void {
  shownAt = performance.now();
}

/** A press now was meant for what stood here before. */
export function tooEarly(): boolean {
  return performance.now() - shownAt < REACTION_MS;
}

/** `node` slides to its place from this far away. */
export function slidesIn(node: HTMLElement, from: { x?: number; y?: number }, delay = 0): void {
  const now = performance.now();
  slides = slides.filter((slide) => slide.node.isConnected && now < slide.start + MOVE_MS + AIM_MS);
  slides.push({ node, x: from.x ?? 0, y: from.y ?? 0, since: now, start: now + delay });
}

function leftToGo(slide: Slide, at: number): number {
  return 1 - ease((at - slide.start) / MOVE_MS);
}

/** Another control stood at this point a moment ago, so the person can have aimed at that one. */
function slidUnder(pressed: Element, x: number, y: number, aim: Aim | null): boolean {
  const now = performance.now();
  for (const slide of slides) {
    if (now >= slide.start + MOVE_MS + AIM_MS) continue;
    // A mouse that moved during the slide says what the person aimed at.
    if (aim && aim.at >= slide.since) {
      if (aim.control && aim.control !== pressed && slide.node.contains(aim.control)) return true;
      continue;
    }
    // A control that keeps still can wait under what slides over it.
    if (slide.x && (pressed.closest(STILL) || !slide.node.contains(pressed))) continue;
    const back = leftToGo(slide, now - AIM_MS) - leftToGo(slide, now);
    for (const control of slide.node.querySelectorAll<HTMLElement>(CONTROL)) {
      if (control === pressed || control.contains(pressed) || slide.x && control.closest(STILL)) continue;
      const box = control.getBoundingClientRect();
      if (!box.width) continue;
      const [dx, dy] = [slide.x * back, slide.y * back];
      if (x >= box.left + Math.min(0, dx) && x <= box.right + Math.max(0, dx)
        && y >= box.top + Math.min(0, dy) && y <= box.bottom + Math.max(0, dy)) return true;
    }
  }
  return false;
}

/** Stops each press of a mouse or a finger on a control that the person cannot have aimed at. */
export function stopMissedPresses(inReview: (target: Element) => boolean): () => void {
  let missed = false;
  let downAt = 0;
  let downOn: Element | null = null;
  let aim: Aim | null = null;
  const controlAt = (event: Event): Element | null => event.target instanceof Element ? event.target.closest(CONTROL) : null;
  const moved = (event: PointerEvent): void => {
    if (event.pointerType !== "mouse" || aim && Math.hypot(event.clientX - aim.x, event.clientY - aim.y) < TREMOR_PX) return;
    aim = { x: event.clientX, y: event.clientY, at: event.timeStamp, control: controlAt(event) };
  };
  const down = (event: PointerEvent): void => {
    const control = controlAt(event);
    downAt = event.timeStamp;
    downOn = control;
    missed = control !== null && inReview(control) && (tooEarly() || slidUnder(control, event.clientX, event.clientY, event.pointerType === "mouse" ? aim : null));
  };
  const click = (event: MouseEvent): void => {
    // A click with no detail comes from a key or from the app.
    if (event.detail === 0) return;
    // The click of a finger lands on what is there at the lift, which can be the next card.
    const control = controlAt(event);
    const landedElsewhere = control !== null && control !== downOn && downAt < shownAt + MOVE_MS + AIM_MS && inReview(control);
    if (!missed && !landedElsewhere) return;
    missed = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("pointermove", moved, true);
  window.addEventListener("pointerdown", down, true);
  window.addEventListener("click", click, true);
  return () => {
    window.removeEventListener("pointermove", moved, true);
    window.removeEventListener("pointerdown", down, true);
    window.removeEventListener("click", click, true);
  };
}

/** Keeps the side-by-side controls of a card in their final place while it slides in from `from`.
 *  The edge of the card uncovers them. `move` is the animation of the card. */
export function keepControlsStill(card: HTMLElement, from: number, move: Animation): void {
  const held = new Map<Element, Animation>();
  const hold = (): void => {
    for (const row of card.querySelectorAll(STILL)) {
      if (held.has(row) || row.parentElement?.closest(STILL)) continue;
      const still = row.animate([{ transform: `translate(${-from}px, 0px)` }, { transform: "translate(0px, 0px)" }], { duration: MOVE_MS, easing: EASE });
      held.set(row, still);
      // Both must share one clock, or the row trembles.
      if (move.startTime !== null) still.startTime = move.startTime;
      else void move.ready.then(() => { still.startTime = move.startTime; }, () => {});
    }
  };
  hold();
  // Parts of a card can load while it slides.
  const watch = new MutationObserver(hold);
  watch.observe(card, { childList: true, subtree: true });
  const end = (): void => {
    watch.disconnect();
    for (const still of held.values()) still.cancel();
  };
  move.finished.then(end, end);
}
