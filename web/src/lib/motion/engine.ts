import { EASE, TIMINGS, cssTiming, ease, type TimingName } from "./timings";

export type MotionValues = Partial<Record<"x" | "y" | "scale" | "opacity" | "height" | "width" | "marginLeft", number>>;
type Property = keyof MotionValues;

export type MoveOptions = {
  from?: MotionValues;
  delay?: number;
  hold?: boolean;
  pseudoElement?: string;
};

type Channel = { from: number; target: number; start: number; delay: number; duration: number; end: number; hold: boolean };
type Track = { channels: Map<Property, Channel>; animation: Animation | null; waiting: (() => void)[]; movingSince: number | null };

const tracks = new WeakMap<Element, Map<string, Track>>();
const REST: Record<string, number> = { x: 0, y: 0, scale: 1, opacity: 1 };
const FRAME_MS = 1000 / 120;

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
  if (at >= channel.end) return channel.target;
  const t = (at - channel.start - channel.delay) / channel.duration;
  if (t <= 0) return channel.from;
  return channel.from + (channel.target - channel.from) * ease(t);
}


function keyframe(values: Map<Property, number>): Keyframe {
  const frame: Keyframe = {};
  const transform: string[] = [];
  if (values.has("x") || values.has("y")) transform.push(`translate(${values.get("x") ?? 0}px, ${values.get("y") ?? 0}px)`);
  if (values.has("scale")) transform.push(`scale(${values.get("scale")})`);
  if (transform.length) frame.transform = transform.join(" ");
  if (values.has("opacity")) frame.opacity = String(values.get("opacity"));
  if (values.has("height")) frame.height = `${values.get("height")}px`;
  if (values.has("width")) frame.width = `${Math.max(0, values.get("width")!)}px`;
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

function play(node: Element, pseudoElement: string, current: Track): number {
  const start = now();
  current.animation?.cancel();
  current.animation = null;
  if (current.channels.size === 0) return 0;
  const end = Math.max(...[...current.channels.values()].map((channel) => channel.end));
  const duration = Math.max(FRAME_MS, end - start);
  // The browser draws one curve by itself. Values that started at different times, or a width that is cut at 0, need each step.
  const together = [...current.channels].every(([property, channel]) => channel.from === channel.target
    || (channel.start === start && !channel.delay && channel.end === end && !(property === "width" && Math.min(channel.from, channel.target) < 0)));
  const count = together ? 2 : Math.max(2, Math.ceil(duration / FRAME_MS) + 1);
  const frames: Keyframe[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = start + (duration * i) / (count - 1);
    frames.push(keyframe(new Map([...current.channels].map(([property, channel]) => [property, sample(channel, at)]))));
  }
  const animation = node.animate(frames, { duration, easing: together ? EASE : "linear", fill: "forwards", pseudoElement: pseudoElement || undefined });
  current.animation = animation;
  const continuing = current.movingSince !== null && start > current.movingSince;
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
  animation.finished.then(() => {
    if (current.animation !== animation) return;
    rest(node, pseudoElement, current);
  }, () => {});
  return duration;
}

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

export function move(node: Element, to: MotionValues, timingName: TimingName, options: MoveOptions = {}): { duration: number; finished: Promise<void> } {
  const pseudoElement = options.pseudoElement ?? "";
  const current = track(node, pseudoElement);
  const at = now();
  const duration = reduced() ? 0 : TIMINGS[timingName].duration * 1000;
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
    current.channels.set(key, { from: value, target, start: at, delay, duration: time, end: at + delay + time, hold: options.hold ?? false });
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

/** The animation that moves this element now. */
export function runningMove(node: Element): Animation | null {
  return tracks.get(node)?.get("")?.animation ?? null;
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
