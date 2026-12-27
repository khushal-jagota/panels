/** A finger that moves something sideways. It knows no page and no sidebar: it asks what to move,
 *  moves that with the finger, and says to which end it goes at the lift. */

export type Moved = {
  /** The way of the finger, in px, from one end to the other. */
  reach: number;
  /** Where it stands now, from 0 to 1. A finger that goes right makes it more. */
  at: number;
  /** A slow finger that lifts beyond this part goes to the end. */
  middle?: number;
  draw: (part: number) => void;
  end: (part: number, toEnd: boolean) => void;
};

const SLOP_PX = 8;
/** A faster finger decides by its direction. */
const FLICK_PX_PER_MS = 0.3;
const SPEED_WINDOW_MS = 80;

/** To which end it goes at the lift. */
export function dragGoesToEnd(part: number, speed: number, middle = 0.5): boolean {
  return Math.abs(speed) > FLICK_PX_PER_MS ? speed > 0 : part > middle;
}

/** Whether a first movement belongs to us: more sideways than up or down. Null: too short to tell. */
export function dragIsSideways(dx: number, dy: number): boolean | null {
  if (Math.hypot(dx, dy) < SLOP_PX) return null;
  return Math.abs(dx) > Math.abs(dy);
}

export function followDrag(element: HTMLElement, choose: (drag: { direction: 1 | -1; x: number; target: Element }) => Moved | null): () => void {
  let touch: { id: number; x: number; y: number; target: Element } | null = null;
  let drag: { moved: Moved; from: number; start: number; part: number; samples: [time: number, x: number][] } | null = null;

  function start(event: TouchEvent): void {
    finish(null);
    if (event.touches.length > 1) return;
    const { identifier: id, clientX: x, clientY: y, target } = event.touches[0];
    touch = target instanceof Element ? { id, x, y, target } : null;
  }

  function move(event: TouchEvent): void {
    const point = touch && [...event.touches].find((one) => one.identifier === touch!.id);
    if (!touch || !point) return;
    const { clientX: x, clientY: y } = point;
    if (!drag) {
      const sideways = dragIsSideways(x - touch.x, y - touch.y);
      if (sideways === null) return;
      // A list that already scrolls keeps its finger, and the browser then does not let us stop it.
      const moved = sideways && event.cancelable ? choose({ direction: x > touch.x ? 1 : -1, x: touch.x, target: touch.target }) : null;
      if (!moved) { touch = null; return; }
      drag = { moved, from: x, start: moved.at, part: moved.at, samples: [] };
    }
    if (event.cancelable) event.preventDefault();
    drag.samples.push([event.timeStamp, x]);
    while (drag.samples.length > 2 && event.timeStamp - drag.samples[0][0] > SPEED_WINDOW_MS) drag.samples.shift();
    drag.part = Math.min(1, Math.max(0, drag.start + (x - drag.from) / drag.moved.reach));
    drag.moved.draw(drag.part);
  }

  /** `time` is null for a touch that the system took away: everything returns to where it was. */
  function finish(time: number | null): void {
    const ended = drag;
    touch = null;
    drag = null;
    if (!ended) return;
    if (time === null) { ended.moved.end(ended.part, ended.start > 0.5); return; }
    const first = ended.samples[0], last = ended.samples.at(-1)!;
    const speed = last[0] > first[0] && time - last[0] <= SPEED_WINDOW_MS ? (last[1] - first[1]) / (last[0] - first[0]) : 0;
    ended.moved.end(ended.part, dragGoesToEnd(ended.part, speed, ended.moved.middle));
  }

  const lift = (event: TouchEvent) => finish(event.timeStamp);
  const cancel = () => finish(null);
  element.addEventListener("touchstart", start, { passive: true });
  element.addEventListener("touchmove", move, { passive: false });
  element.addEventListener("touchend", lift, { passive: true });
  element.addEventListener("touchcancel", cancel, { passive: true });
  return () => {
    cancel();
    element.removeEventListener("touchstart", start);
    element.removeEventListener("touchmove", move);
    element.removeEventListener("touchend", lift);
    element.removeEventListener("touchcancel", cancel);
  };
}
