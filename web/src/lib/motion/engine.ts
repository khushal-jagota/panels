import { TIMINGS, cssTiming, ease, type TimingName } from "./timings";

export type MotionValues = Partial<Record<"x" | "y" | "scale" | "opacity" | "height" | "width" | "marginLeft", number>>;
type Property = keyof MotionValues;

export type MoveOptions = {
  from?: MotionValues;
  delay?: number;
  hold?: boolean;
  pseudoElement?: string;
};

type Channel = {
  from: number; target: number; start: number; delay: number; duration: number; end: number; hold: boolean;
  /** The curve on screen, until the browser draws the turn. */
  before: ((at: number) => number) | null;
};
type Track = { channels: Map<Property, Channel>; animation: Animation | null; waiting: (() => void)[]; movingSince: number | null };

const tracks = new WeakMap<Element, Map<string, Track>>();
const REST: Record<string, number> = { x: 0, y: 0, scale: 1, opacity: 1 };
const FRAME_MS = 1000 / 120;
const PAGE_FRAME_MS = 1000 / 60;

function measured(node: Element, key: Property): number {
  if (key === "marginLeft") return parseFloat(getComputedStyle(node).marginLeft) || 0;
  return key === "height" ? node.getBoundingClientRect().height : node.getBoundingClientRect().width;
}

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

function settleTurns(current: Track, at: number, ahead = 0): void {
  for (const channel of current.channels.values()) {
    if (!channel.before || channel.start >= at) continue;
    channel.from = channel.before(at + ahead);
    channel.before = null;
    channel.start = at;
    channel.end = at + channel.delay + (channel.from === channel.target ? 0 : channel.duration);
  }
}

/** The page draws height, width and margin, so they stand still while it works. The first frame after
 *  the work can still carry an old time, so two frames are looked at. */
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
  // A hidden window draws nothing, so no move ends there by itself.
  setTimeout(() => {
    if (typeof document !== "undefined" && document.hidden && current.animation === animation) rest(node, pseudoElement, current);
  }, duration);
  const turning = [...current.channels.values()].some((channel) => channel.before);
  animation.finished.then(() => {
    if (!turning && current.animation === animation) rest(node, pseudoElement, current);
  }, () => {});
  if (turning) {
    // The next frame can be slow, and the browser moves on through it, so the turn waits for one more.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (current.animation !== animation) return;
      // The browser draws the turn one frame later. A start from here steps back by that frame.
      settleTurns(current, now(), PAGE_FRAME_MS);
      play(node, pseudoElement, current, true);
    }));
    return duration;
  }
  if (continuing && [...current.channels.keys()].some((key) => !(key in REST))) skipWork(current, animation, start);
  return duration;
}

function rest(node: Element, pseudoElement: string, current: Track): void {
  for (const [property, channel] of current.channels) {
    channel.before = null;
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

/** `finished` is the real end. The browser can draw the move late, so `duration` can pass before it. */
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

/** After hold, the next move continues from the same place; call it in the same task. */
export function hold(node: Element): void {
  const current = tracks.get(node)?.get("");
  if (!current) return;
  current.animation?.cancel();
  current.animation = null;
}

export function valueNow(node: Element, property: Property): number {
  const channel = tracks.get(node)?.get("")?.channels.get(property);
  return channel ? sample(channel, now()) : REST[property] ?? 0;
}

export function isMoving(node: Element, pseudoElement = ""): boolean {
  return (tracks.get(node)?.get(pseudoElement)?.channels.size ?? 0) > 0;
}

export function release(node: Element): void {
  const byPseudo = tracks.get(node);
  if (!byPseudo) return;
  for (const [pseudoElement, current] of byPseudo) {
    current.channels.clear();
    rest(node, pseudoElement, current);
  }
}

export function blend(node: Element, frames: Keyframe[], timingName: TimingName): Animation | null {
  if (reduced() || typeof node.animate !== "function") return null;
  const { easing, milliseconds } = cssTiming(timingName);
  return node.animate(frames, { duration: milliseconds, easing });
}
