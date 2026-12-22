import { FLICK_PX_PER_MS, HALF, MAX_SLOPE, QUIET_MS, SPEED_WINDOW_MS, START_PX } from "../config";

/** -1 goes back: the fingers move right. 1 goes forward: they move left. */
export type SwipeDirection = -1 | 1;

export type WheelReading = { deltaX: number; deltaY: number; time: number;
  /** The fingers have lifted and the scroll runs on. Chromium marks these events on a Mac. */
  momentum: boolean;
  /** The step is a whole number of mouse wheel steps. A trackpad can land on one too. */
  wheelSteps: boolean };

export type SwipeHandlers = {
  /** Asked as the fingers land: may this scroll turn the page that way? Null while the page of the
   *  last swipe still changes. The gesture then asks again, and its first answer holds. */
  allows: () => { back: boolean; forward: boolean } | null;
  begin: (direction: SwipeDirection) => void;
  /** How far the fingers went in the swipe's direction, never less than 0. */
  travel: (px: number) => void;
  /** The fingers lifted, moving at this speed (px per ms) in the swipe's direction. */
  lift: (speed: number) => void;
};

/** Tells a page swipe from every other scroll. One gesture runs from the fingers landing to
 *  their lift. It is a swipe or it is not, and that never changes before the lift. */
export function createSwipeGesture(handlers: SwipeHandlers) {
  let gesture: { x: number; y: number; last: number; allowed: { back: boolean; forward: boolean } | null; refused: boolean } | null = null;
  let swipe: { direction: SwipeDirection; travel: number; samples: [time: number, travel: number][] } | null = null;

  function lifted(time: number): void {
    gesture = null;
    if (!swipe) return;
    const recent = swipe.samples.filter(([at]) => time - at <= SPEED_WINDOW_MS);
    const last = recent.at(-1);
    // A busy page gets the last movements as one event, so their speed is counted from the one before.
    const first = recent.length > 1 ? recent[0] : swipe.samples.at(-2);
    swipe = null;
    handlers.lift(first && last && last[0] > first[0] ? (last[1] - first[1]) / (last[0] - first[0]) : 0);
  }

  function follow(deltaX: number, time: number): void {
    if (!swipe) return;
    swipe.travel = Math.max(0, swipe.travel + deltaX * swipe.direction);
    swipe.samples.push([time, swipe.travel]);
    while (swipe.samples.length > 2 && time - swipe.samples[0][0] > SPEED_WINDOW_MS) swipe.samples.shift();
    handlers.travel(swipe.travel);
  }

  return {
    wheel(reading: WheelReading): void {
      const { deltaX, deltaY, time } = reading;
      // Only moving fingers leave momentum, so their speed is that of their last movement. This event
      // can come late from a busy moment, and that is no rest.
      if (reading.momentum) { lifted(swipe?.samples.at(-1)?.[0] ?? time); return; }
      if (swipe) { follow(deltaX, time); return; }
      if (gesture && time - gesture.last > QUIET_MS) gesture = null;
      // A mouse sends nothing but whole steps. After any other movement, the fingers are on a trackpad.
      if (!gesture && reading.wheelSteps) return;
      gesture ??= { x: 0, y: 0, last: time, allowed: handlers.allows(), refused: false };
      gesture.last = time;
      if (gesture.refused) return;
      gesture.x += deltaX;
      gesture.y += deltaY;
      const { x, y } = gesture;
      if (Math.abs(x) < START_PX && Math.abs(y) < START_PX) return;
      const direction: SwipeDirection = x < 0 ? -1 : 1;
      if (Math.abs(y) > Math.abs(x) * MAX_SLOPE) { gesture.refused = true; return; }
      const allowed = gesture.allowed ??= handlers.allows();
      if (!allowed) return;
      if (!(direction < 0 ? allowed.back : allowed.forward)) { gesture.refused = true; return; }
      swipe = { direction, travel: 0, samples: [[time, 0]] };
      handlers.begin(direction);
    },
    /** The fingers left the trackpad, or something else ended the swipe. */
    lifted,
    /** The page changed under the fingers: the rest of this gesture is nothing. */
    drop(): void {
      swipe = null;
      if (gesture) gesture.refused = true;
    },
    get swiping(): boolean { return swipe !== null; },
  };
}

/** Whether the page changes, from how much of the way the swipe went and its speed at the lift. */
export function swipeGoes(part: number, speed: number): boolean {
  return speed > FLICK_PX_PER_MS || (part > HALF && speed > -FLICK_PX_PER_MS / 4);
}
