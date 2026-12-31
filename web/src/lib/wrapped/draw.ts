import { AVATAR_CHARACTERS, AVATAR_COLOURS, AVATAR_EYES } from "../../../../server/managers/logic/avatar";
import { loadFelt, paintFelt, restingPose, type AvatarPose } from "../avatars/felt";

export type Pen = CanvasRenderingContext2D;
export type Who = { character: string; eyes: string; colour: string };
const { PI, sin, min, max, round, floor } = Math;
export const TAU = PI * 2;
export const clamp = (v: number, a = 0, b = 1) => max(a, min(b, v));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** How far a move is that starts at `at` and takes `length` seconds. */
export const part = (t: number, at: number, length: number) => clamp((t - at) / length);
export const out = (v: number) => 1 - (1 - v) ** 3;
export const both = (v: number) => (v < .5 ? 4 * v ** 3 : 1 - (-2 * v + 2) ** 3 / 2);
export const comes = (t: number, at: number, length: number) => out(part(t, at, length));
export const goes = (t: number, at: number, length: number) => both(part(t, at, length));
/** The same number for the same seed, so that a screen always looks the same. */
export const chance = (seed: number) => { const v = sin(seed * 127.1 + 311.7) * 43758.5453; return v - floor(v); };
let awake = false;
/** When the picture on the page changes next, in `life`. The player sets it to never before it draws, and sleeps until then. */
export const due = { at: Infinity };
/** Says that something moves now, or `after` that many seconds. */
export const stirs = (life: number, after = 0) => { due.at = min(due.at, life + after); return life; };
/** Nobody blinks in a picture. */
export const keepAwake = (on: boolean) => { awake = on; };
export const blinks = (life: number, seed: number) => { if (awake) return 0; const every = 3.1 + 2.6 * chance(seed), at = (life + every * chance(seed + 9)) % every; stirs(life, at < .16 ? 0 : every - at); return at < .16 ? sin(at / .16 * PI) : 0; };
export const slab = (w: number, h = w) => Object.assign(document.createElement("canvas"), { width: max(1, round(w)), height: max(1, round(h)) });

let wall: HTMLImageElement, you: HTMLImageElement;
const picture = async (source: string) => { const image = new Image(); image.src = source; await image.decode(); return image; };
export async function loadPictures(wallSource: string, youSource: string) { [wall, you] = await Promise.all([picture(wallSource), picture(youSource)]); }
export const loadStaff = (staff: readonly Who[]) => Promise.all([...new Set(staff.map((one) => one.character))].map((name) => loadFelt(name as never)));

const cloths = new Map<string, HTMLCanvasElement>(), patterns = new WeakMap<Pen, Map<string, CanvasPattern>>();
/** A colour as felt. */
export function cloth(p: Pen, colour: string): CanvasPattern {
  let own = patterns.get(p); if (!own) patterns.set(p, own = new Map());
  let made = own.get(colour); if (made) return made;
  let tile = cloths.get(colour);
  if (!tile) {
    tile = slab(305, 215); const q = tile.getContext("2d")!;
    q.fillStyle = colour; q.fillRect(0, 0, 305, 215); q.globalCompositeOperation = "overlay"; q.globalAlpha = .8; q.drawImage(wall, 0, 0, 305, 215);
    cloths.set(colour, tile);
  }
  own.set(colour, made = p.createPattern(tile, "repeat")!); return made;
}
/** Dark or cream, whichever a person can read on this colour. */
export function inkOn(colour: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => (parseInt(colour.slice(at, at + 2), 16) / 255) ** 2.2);
  return .2126 * r + .7152 * g + .0722 * b > .2 ? "#17120d" : "#fff3e2";
}
export function box(p: Pen, x: number, y: number, w: number, h: number, r: number, colour: string, shadow = 3) {
  if (w <= 0 || h <= 0) return;
  if (shadow) { p.fillStyle = "rgba(8,4,12,.28)"; p.beginPath(); p.roundRect(x + shadow * .4, y + shadow, w, h, r); p.fill(); }
  p.save(); p.translate(x, y); p.fillStyle = cloth(p, colour); p.beginPath(); p.roundRect(0, 0, w, h, min(r, w / 2, h / 2)); p.fill(); p.restore();
}
export function stitch(p: Pen, x: number, y: number, w: number, h: number, r: number, colour: string, inset = 7, width = 1.6) {
  p.save(); p.strokeStyle = colour; p.lineWidth = width; p.lineCap = "round"; p.setLineDash([6, 5]); p.beginPath(); p.roundRect(x + inset, y + inset, w - 2 * inset, h - 2 * inset, max(1, r - inset / 2)); p.stroke(); p.restore();
}
export function disc(p: Pen, x: number, y: number, r: number, colour: string, shadow = 0) {
  if (r <= 0) return;
  if (shadow) { p.fillStyle = "rgba(8,4,12,.3)"; p.beginPath(); p.arc(x + shadow * .4, y + shadow, r, 0, TAU); p.fill(); }
  p.save(); p.translate(x, y); p.fillStyle = cloth(p, colour); p.beginPath(); p.arc(0, 0, r, 0, TAU); p.fill(); p.restore();
}
export function words(p: Pen, text: string, x: number, y: number, size: number, colour: string, align: CanvasTextAlign = "center", face = "serif") {
  p.font = face === "serif" ? `400 ${size}px WrappedSerif` : `600 ${size}px WrappedSans`; p.textAlign = align; p.textBaseline = "alphabetic"; p.fillStyle = colour; p.fillText(text, x, y);
}
/** Words from the left on up to three lines, as large as the box allows. `moved` says how far they are from their place. */
export function headline(p: Pen, text: string, x: number, y: number, w: number, h: number, colour: string, moved: (bottom: number) => number) {
  const wide = (one: string) => p.measureText(one).width / 100, lines: string[] = []; p.font = "400 100px WrappedSerif"; let size = h / 3;
  for (; ; size -= 1) { lines.length = 0; for (const word of text.split(" ")) { const longer = [lines.at(-1), word].filter(Boolean).join(" "); if (lines.length && wide(longer) * size <= w) lines[lines.length - 1] = longer; else lines.push(word); } if (size < 12 || (lines.length <= 3 && lines.every((line) => wide(line) * size <= w))) break; }
  const by = moved(y + lines.length * size); lines.forEach((line, i) => words(p, line, x, y + by + (i + .8) * size, size, colour, "left"));
}
/** The words on one or two lines, as large as the box allows. */
export function fitted(p: Pen, text: string, x: number, y: number, w: number, h: number, colour: string) {
  const all = text.split(" "), cuts = all.map((_, i) => [all.slice(0, i + 1).join(" "), all.slice(i + 1).join(" ")].filter(Boolean));
  p.font = "400 100px WrappedSerif"; const wide = (one: string) => p.measureText(one).width / 100;
  const best = cuts.map((lines) => ({ lines, size: min(w / max(...lines.map(wide)), h / (lines.length * 1.12)), widest: max(...lines.map(wide)) })).sort((a, b) => b.size - a.size || a.widest - b.widest)[0];
  best.lines.forEach((line, i) => words(p, line, x, y + (i - (best.lines.length - 1) / 2) * best.size * 1.12 + best.size * .33, best.size, colour));
}

export type Pose = Partial<AvatarPose> & { tilt?: number; alpha?: number; dim?: number; shadow?: boolean };
const drawn = new Map<string, HTMLCanvasElement>();
const near = (v = 0, steps: number) => round(v * steps) / steps;
function character(who: Who, size: number, pose: Pose): HTMLCanvasElement {
  const small = size <= 80, still = { gx: near(pose.gx, small ? 4 : 24), gy: near(pose.gy, small ? 4 : 24), blink: near(pose.blink, small ? 2 : 8), hit: near(pose.hit, small ? 1 : 24), x: near(pose.x, 24), y: near(pose.y, 24) };
  const key = JSON.stringify([who, small, still]), known = drawn.get(key);
  if (known) { drawn.delete(key); drawn.set(key, known); return known; }
  const canvas = slab(small ? 172 : 400);
  paintFelt(canvas, small ? 60 : 200, "hero", { character: AVATAR_CHARACTERS.indexOf(who.character as never), eyes: AVATAR_EYES.indexOf(who.eyes as never), colour: max(0, AVATAR_COLOURS.indexOf(who.colour as never)) }, { ...restingPose(), ...still }, 1.12);
  drawn.set(key, canvas); if (drawn.size > 90) drawn.delete(drawn.keys().next().value!);
  return canvas;
}
const shades = new Map<string, HTMLCanvasElement>();
function shade(who: Who): HTMLCanvasElement {
  let made = shades.get(who.character); if (made) return made;
  // Safari has no filter on a canvas, so the soft edge comes from the shadow of a character who stands outside.
  const q = slab(110).getContext("2d")!; q.shadowColor = "#000"; q.shadowBlur = 8; q.shadowOffsetX = 200; q.drawImage(character(who, 60, {}), 4 - 200, 4, 102, 102);
  shades.set(who.character, made = q.canvas); return made;
}
const darks = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();
/** The outline of a character, filled with night. */
function dark(of: HTMLCanvasElement): HTMLCanvasElement {
  let made = darks.get(of); if (made) return made;
  const q = slab(of.width).getContext("2d")!; q.drawImage(of, 0, 0); q.globalCompositeOperation = "source-in"; q.fillStyle = "#0a0714"; q.fillRect(0, 0, of.width, of.width);
  darks.set(of, made = q.canvas); return made;
}
/** A member of the staff, who stands on `foot`. */
export function staff(p: Pen, who: Who, x: number, foot: number, size: number, pose: Pose = {}) {
  if (size < 4 || pose.alpha === 0) return;
  const w = size * 1.12, top = foot - size * .94 - size * .06;
  p.save(); if (pose.alpha != null) p.globalAlpha *= pose.alpha;
  if (pose.tilt) { p.translate(x, foot); p.rotate(pose.tilt); p.translate(-x, -foot); }
  if (pose.shadow !== false) { p.save(); p.globalAlpha *= .42; p.beginPath(); p.rect(x - size, foot - size * 1.6, size * 2, size * 1.6); p.clip(); p.drawImage(shade(who), x - w / 2 + size * .035, top + size * .045, w * 1.0, w * 1.0); p.restore(); }
  p.drawImage(character(who, size, pose), x - w / 2, top, w, w);
  if (pose.dim) { p.globalAlpha *= pose.dim * .72; p.drawImage(dark(character(who, size, pose)), x - w / 2, top, w, w); }
  p.restore();
}
/** The person of this home, who is not one of the staff. */
export function person(p: Pen, x: number, foot: number, height: number, pose: Pose = {}) {
  const w = height * 241 / 265, s = w / 241;
  p.save(); p.translate(x, foot); p.rotate(pose.tilt ?? 0); p.drawImage(you, -w / 2, -height, w, height); p.translate(-w / 2, -height); p.scale(s, s);
  for (const at of [81.5, 157.8]) {
    p.fillStyle = "#8f8c86"; p.beginPath(); p.arc(at, 100, 21, 0, TAU); p.fill(); p.save(); p.translate(at, 100); p.scale(1, max(.06, 1 - (pose.blink ?? 0) * .95));
    p.fillStyle = "#f6f2e6"; p.beginPath(); p.arc(0, 0, 19.5, 0, TAU); p.fill(); p.clip(); p.fillStyle = "#0b0a09"; p.beginPath(); p.arc((pose.gx ?? 0) * 9, (pose.gy ?? 0) * 9, 9.2, 0, TAU); p.fill(); p.restore();
  }
  p.restore();
}
