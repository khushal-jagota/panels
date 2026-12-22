/** Panels' motion engine: every move runs on a timing from `timings.ts`, owned here.
 *
 * A caller says where an element should be (`move(node, { y: 0, opacity: 1 }, "move")`) and
 * never how long or on which curve. The engine keeps, for every element, each moving value as a
 * plain timed curve that it can read at any instant. A new `move` on an element that is still
 * moving starts from where the element is, on a fresh curve, so a move can turn around halfway
 * without a jump and never swings past its target. The page can work for a while before it draws
 * that turn. The fresh curve starts from what is on screen then, so the work cuts nothing off it.
 *
 * The motion itself is handed to the browser as Web Animations keyframes sampled at 120 a second.
 * Transform and opacity then run on the compositor, at the display's own rate, even while the
 * page is busy. Height, width and margin run on the main thread, as any layout change must. */
import { TIMINGS, cssTiming, ease, type TimingName } from "./timings";

/** x and y move in px, scale is a factor, opacity 0..1, height, width and marginLeft in px. */
export type MotionValues = Partial<Record<"x" | "y" | "scale" | "opacity" | "height" | "width" | "marginLeft", number>>;
type Property = keyof MotionValues;

export type MoveOptions = {
  /** Where to start when the element is not already moving. A FLIP passes its offset here. */
  from?: MotionValues;
  /** Wait this long (ms) before starting, e.g. to make room before a row fades in. */
  delay?: number;
  /** Keep the end state after the move (e.g. opacity 0 until the caller removes the node).
   *  Otherwise the element goes back to its own CSS once it rests. */
  hold?: boolean;
  /** A pseudo-element of the node, such as "::backdrop". */
  pseudoElement?: string;
};

/** One moving value: from `from` at `start` (after `delay`) to `target` over `duration` ms.
 *  `before` is set when it turned halfway: the curve it still follows until the turn is drawn. */
type Channel = {
  from: number; target: number; start: number; delay: number; duration: number; end: number; hold: boolean;
  before: ((at: number) => number) | null;
};
/** `movingSince` is when the element began to move from rest, until it rests again. */
type Track = { channels: Map<Property, Channel>; animation: Animation | null; waiting: (() => void)[]; movingSince: number | null };

const tracks = new WeakMap<Element, Map<string, Track>>();
const REST: Record<string, number> = { x: 0, y: 0, scale: 1, opacity: 1 };
const FRAME_MS = 1000 / 120;
/** The time between two frames that the page draws when it is not busy. */
const PAGE_FRAME_MS = 1000 / 60;

/** Where a layout value stands now, for a move that starts from rest with no `from`. */
function measured(node: Element, key: Property): number {
  if (key === "marginLeft") return parseFloat(getComputedStyle(node).marginLeft) || 0;
  return key === "height" ? node.getBoundingClientRect().height : node.getBoundingClientRect().width;
}

/** The time every sample is taken at: the frame the browser is drawing. */
function now(): number {
  const time = typeof document === "undefined" ? null : document.timeline?.currentTime;
  return typeof time === "number" ? time : performance.now();
}

function reduced(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function sample(channel: Channel, at: number): number {
  if (channel.before) return channel.before(at);
  if (at >= channel.end) return channel.target;
  const t = (at - channel.start - channel.delay) / channel.duration;
  if (t <= 0) return channel.from;
  return channel.from + (channel.target - channel.from) * ease(t);
}

/** Start the own curve of each value that turned in an earlier frame, from where it is now, or
 *  `ahead` ms later if the browser draws it only then. */
function settleTurns(current: Track, at: number, ahead = 0): void {
  for (const channel of current.channels.values()) {
    if (!channel.before || channel.start >= at) continue;
    channel.from = channel.before(at + ahead);
    channel.before = null;
    channel.start = at;
    channel.end = at + channel.delay + (channel.from === channel.target ? 0 : channel.duration);
  }
}

/** The page draws height, width and margin itself, so they stand still while it works. Take that
 *  time off the clock of a move that turned: it goes on from the last place the page drew. The first
 *  frame after the work can still carry an old time, so two frames are looked at. */
function skipWork(current: Track, animation: Animation, drawnAt: number, frames = 2): void {
  requestAnimationFrame(() => {
    if (current.animation !== animation) return;
    const at = now();
    const work = at - drawnAt - PAGE_FRAME_MS;
    if (work > 0) {
      animation.startTime = Number(animation.startTime) + work;
      for (const channel of current.channels.values()) {
        channel.start += work;
        channel.end += work;
      }
    }
    if (frames > 1) skipWork(current, animation, at, frames - 1);
  });
}

function keyframe(values: Map<Property, number>): Keyframe {
  const frame: Keyframe = {};
  const transform: string[] = [];
  if (values.has("x") || values.has("y")) transform.push(`translate(${values.get("x") ?? 0}px, ${values.get("y") ?? 0}px)`);
  if (values.has("scale")) transform.push(`scale(${values.get("scale")})`);
  if (transform.length) frame.transform = transform.join(" ");
  if (values.has("opacity")) frame.opacity = String(values.get("opacity"));
  if (values.has("height")) frame.height = `${values.get("height")}px`;
  if (values.has("width")) frame.width = `${values.get("width")}px`;
  if (values.has("marginLeft")) frame.marginLeft = `${values.get("marginLeft")}px`;
  return frame;
}

function track(node: Element, pseudoElement = ""): Track {
  let byPseudo = tracks.get(node);
  if (!byPseudo) tracks.set(node, (byPseudo = new Map()));
  let found = byPseudo.get(pseudoElement);
  if (!found) byPseudo.set(pseudoElement, (found = { channels: new Map(), animation: null, waiting: [], movingSince: null }));
  return found;
}

/** Draw the move. `fromNextDraw` starts it on the next frame the browser draws, even in flight. */
function play(node: Element, pseudoElement: string, current: Track, fromNextDraw = false): number {
  const start = now();
  current.animation?.cancel();
  current.animation = null;
  if (current.channels.size === 0) return 0;
  const end = Math.max(...[...current.channels.values()].map((channel) => channel.end));
  const duration = Math.max(FRAME_MS, end - start);
  const count = Math.max(2, Math.ceil(duration / FRAME_MS) + 1);
  const frames: Keyframe[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = start + (duration * i) / (count - 1);
    frames.push(keyframe(new Map([...current.channels].map(([property, channel]) => [property, sample(channel, at)]))));
  }
  const animation = node.animate(frames, { duration, fill: "forwards", pseudoElement: pseudoElement || undefined });
  current.animation = animation;
  // A move that continues one in flight keeps the clock, so it carries on from the very instant
  // the last one left off. A move from rest starts on the next frame the browser draws, so its
  // first frame shows where it begins however long this frame takes, and the curves start then.
  const continuing = !fromNextDraw && current.movingSince !== null && start > current.movingSince;
  if (continuing) animation.startTime = start;
  else current.movingSince = start;
  if (!continuing) animation.ready?.then(() => {
    const shift = Number(animation.startTime) - start;
    if (current.animation !== animation || !(shift > 0)) return;
    for (const channel of current.channels.values()) {
      channel.start += shift;
      channel.end += shift;
    }
  }, () => {});
  if ([...current.channels.values()].some((channel) => channel.before)) {
    // The next frame can be the slow one, which draws all that changed in the page. The browser
    // moves on through it, so the turn settles one frame later, when that frame is on screen.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (current.animation !== animation) return;
      // The browser draws this turn on its next frame. A start from here would step back by a frame.
      settleTurns(current, now(), PAGE_FRAME_MS);
      play(node, pseudoElement, current, true);
    }));
    return duration;
  }
  if (continuing && [...current.channels.keys()].some((key) => !(key in REST))) skipWork(current, animation, start);
  animation.finished.then(() => {
    if (current.animation !== animation) return;
    rest(node, pseudoElement, current);
  }, () => {});
  return duration;
}

/** The move has ended: values that go back to the element's own CSS are dropped, held ones stay. */
function rest(node: Element, pseudoElement: string, current: Track): void {
  for (const [property, channel] of current.channels) {
    if (!channel.hold) current.channels.delete(property);
  }
  current.animation?.cancel();
  current.animation = null;
  current.movingSince = null;
  if (current.channels.size > 0) {
    const frame = keyframe(new Map([...current.channels].map(([property, channel]) => [property, channel.target])));
    current.animation = node.animate([frame, frame], { duration: 1, fill: "forwards", pseudoElement: pseudoElement || undefined });
  } else {
    tracks.get(node)?.delete(pseudoElement);
  }
  const waiting = current.waiting;
  current.waiting = [];
  for (const done of waiting) done();
}

/** Move `node` to `to` on the named timing, from wherever it is now.
 *  Returns how long it takes (ms), and a promise for its real end: the browser can draw it late. */
export function move(node: Element, to: MotionValues, timingName: TimingName, options: MoveOptions = {}): { duration: number; finished: Promise<void> } {
  const pseudoElement = options.pseudoElement ?? "";
  const current = track(node, pseudoElement);
  const at = now();
  const duration = reduced() ? 0 : TIMINGS[timingName].duration * 1000;
  settleTurns(current, at);
  const turned = current.movingSince !== null && at > current.movingSince;
  // One value that the page must draw makes the page draw the whole move.
  const drawnByBrowser = [...current.channels.keys(), ...Object.keys(to)].every((key) => key in REST);
  for (const [key, target] of Object.entries(to) as [Property, number][]) {
    const existing = current.channels.get(key);
    const given = options.from?.[key];
    // The same target again keeps the move it is on, so a repeated call does not restart it.
    if (existing && given === undefined && existing.target === target) {
      existing.hold = options.hold ?? false;
      continue;
    }
    let value: number;
    if (given !== undefined) value = given;
    else if (existing) value = sample(existing, at);
    else if (key in REST) value = REST[key];
    else if (pseudoElement === "") value = measured(node, key);
    else value = target;
    const delay = options.delay ?? 0;
    // A value already on its target needs no time. Otherwise it takes the timing's full time.
    const time = value === target ? 0 : duration;
    // A FLIP passes an offset from the new layout, so the curve on screen shifts by the difference.
    const shift = existing ? value - sample(existing, at) : 0;
    const before = turned && drawnByBrowser ? (later: number) => (existing ? sample(existing, later) + shift : value) : null;
    current.channels.set(key, { from: value, target, start: at, delay, duration, end: at + delay + time, hold: options.hold ?? false, before });
  }
  const finished = new Promise<void>((resolve) => current.waiting.push(resolve));
  if (reduced()) {
    rest(node, pseudoElement, current);
    return { duration: 0, finished };
  }
  return { duration: play(node, pseudoElement, current), finished };
}

/** Stop drawing the node's motion but keep its values, so a layout can be measured without it.
 *  The next `move` continues from the same place. Call it in the same task. */
export function hold(node: Element): void {
  const current = tracks.get(node)?.get("");
  if (!current) return;
  current.animation?.cancel();
  current.animation = null;
}

/** Where the node's moving value stands now, or its resting value when it is still. */
export function valueNow(node: Element, property: Property): number {
  const channel = tracks.get(node)?.get("")?.channels.get(property);
  return channel ? sample(channel, now()) : REST[property] ?? 0;
}

/** Whether the node has a move in flight or held. */
export function isMoving(node: Element, pseudoElement = ""): boolean {
  return (tracks.get(node)?.get(pseudoElement)?.channels.size ?? 0) > 0;
}

/** Drop every move on the node at once and give it back to its CSS. */
export function release(node: Element): void {
  const byPseudo = tracks.get(node);
  if (!byPseudo) return;
  for (const [pseudoElement, current] of byPseudo) {
    current.channels.clear();
    rest(node, pseudoElement, current);
  }
}

/** A change of colour (or any value CSS can blend) on a named timing, from rest. A new change
 *  starts from the colour on screen. */
export function blend(node: Element, frames: Keyframe[], timingName: TimingName): Animation | null {
  if (reduced() || typeof node.animate !== "function") return null;
  const { easing, milliseconds } = cssTiming(timingName);
  return node.animate(frames, { duration: milliseconds, easing });
}
