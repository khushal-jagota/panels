import { isProxyAnswer } from "../repeatedReads";
import { AVATAR_COLOURS, AVATAR_CHARACTERS, AVATAR_EYES, type Avatar, type AvatarCharacter } from "../../../../server/managers/logic/avatar";
import { toner, tonePixels, type FeltTone } from "./oklab";

const { PI, sin, cos, min, max } = Math;
const TAU = 2 * PI;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, l = 0, h = 1) => max(l, min(h, v));

export type AvatarRole = "mini" | "peek" | "head" | "settled" | "still" | "hero" | "choice" | "eyes" | "sticker";
export interface AvatarPose { x: number; y: number; gx: number; gy: number; progress: number; hit: number; blink: number; spin: number; }
export const restingPose = (): AvatarPose => ({ x: 0, y: 0, gx: 0, gy: 0, progress: 1, hit: 0, blink: 0, spin: 0 });
export interface FeltLook { character: number; eyes: number; colour: number; blackAndWhite?: boolean; tone?: FeltTone; markStep?: "rest" | "lit"; }
const GOLD = AVATAR_COLOURS.indexOf("colour-gold");
export function colourIndex(family: string | null | undefined): number {
  return Math.max(0, AVATAR_COLOURS.findIndex(key => key === family));
}
export function feltLook(avatar: Avatar, colour: string | null | undefined, blackAndWhite = false): FeltLook {
  return { character: AVATAR_CHARACTERS.indexOf(avatar.character), eyes: AVATAR_EYES.indexOf(avatar.eyes), colour: colourIndex(colour), blackAndWhite };
}

const KINDS = [21, 22, 20, 19, 23, 18, 6, 7, 9, 10, 11, 12, 13, 14, 16, 5, 2, 4, 24, 25];
const ORBIT = 14;
const EDGE = 344, AREA = EDGE * EDGE;

const sources = import.meta.glob<string>("./felt/*.felt", { query: "?url", import: "default", eager: true });
/** The artwork, one number for each pixel: red in the low byte and alpha in the high one. */
const tiles = new Map<number, Uint32Array>();
const loading = new Map<string, Promise<void>>();
let moon: Uint32Array | null = null;

function slab(n: number): HTMLCanvasElement { const c = document.createElement("canvas"); c.width = c.height = n; return c; }
async function fetchArtwork(name: string): Promise<Uint32Array> {
  const response = await fetch(sources[`./felt/${name}.felt`]);
  if (!response.ok || !response.body) throw Object.assign(new Error(`Avatar artwork ${name} did not load`), isProxyAnswer(response.status) && { code: "network" });
  const data = new Uint8Array(await new Response(response.body.pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  if (data.length !== 4 * AREA) throw new Error(`Avatar artwork ${name} is incomplete`);
  const pixels = new Uint32Array(AREA);
  for (let i = 0; i < AREA; i++) pixels[i] = data[i] | data[i + AREA] << 8 | data[i + AREA * 2] << 16 | data[i + AREA * 3] << 24;
  return pixels;
}
function load(name: string, done: (data: Uint32Array) => void): Promise<void> {
  let pending = loading.get(name);
  if (!pending) {
    pending = fetchArtwork(name).then(done);
    pending.catch(() => loading.delete(name));
    loading.set(name, pending);
  }
  return pending;
}
export function feltReady(character: number): boolean {
  const kind = KINDS[character];
  return tiles.has(kind) && (kind !== ORBIT || moon !== null);
}
export function loadFelt(character: AvatarCharacter | number): Promise<void> {
  const index = typeof character === "number" ? character : AVATAR_CHARACTERS.indexOf(character);
  const name = AVATAR_CHARACTERS[index], kind = KINDS[index];
  const own = load(name, (data) => { tiles.set(kind, data); });
  if (kind !== ORBIT) return own;
  return Promise.all([own, load("moon", (data) => { moon = data; })]).then(() => undefined);
}

const CREAM = "#f4ddac";
const STEPS = ["deep", "rest", "lit", "fill", "light"] as const;
const ACCENTS = [13, 13, 5, 1, 2, 13, 2, 5, 13, 5, 1, 3, 7, 1, GOLD, 2, 3, 7];
let shades: Uint8ClampedArray | null = null;
const palette = { ink: "", ivory: "", white: "", deep: [] as string[] };
function sampleTokens(): void {
  if (shades) return;
  const style = getComputedStyle(document.documentElement), token = (name: string) => style.getPropertyValue("--" + name).trim();
  const sampler = Object.assign(document.createElement("canvas"), { width: AVATAR_COLOURS.length, height: STEPS.length }).getContext("2d", { willReadFrequently: true })!;
  for (const [x, key] of AVATAR_COLOURS.entries()) for (const [y, step] of STEPS.entries()) {
    sampler.fillStyle = token(`${key}-${step}`); sampler.fillRect(x, y, 1, 1);
  }
  shades = sampler.getImageData(0, 0, AVATAR_COLOURS.length, STEPS.length).data;
  palette.ink = token("felt-ink"); palette.ivory = token("felt-ivory"); palette.white = token("media-overlay-text");
  palette.deep = AVATAR_COLOURS.map((key) => token(`${key}-deep`));
}
const tint = (index: number, step: number) => shades!.subarray(4 * (index + AVATAR_COLOURS.length * step), 4 * (index + AVATAR_COLOURS.length * step) + 3);

/** `packed` is the same pixels as `image`, one number for each as in the artwork. */
let work: { image: ImageData; packed: Uint32Array } | null = null;
function workspace() {
  if (!work) { const image = new ImageData(EDGE, EDGE); work = { image, packed: new Uint32Array(image.data.buffer) }; }
  return work;
}
const layers = new Map<number, HTMLCanvasElement>(), large = new Map<number, HTMLCanvasElement>(), dyes = new Map<number, Uint32Array>();
function toneTable(plain: Uint32Array, tone: FeltTone, key: number): Uint32Array {
  const cached = dyes.get(key); if (cached) return cached;
  const d = plain.slice();
  tonePixels(d, tone);
  dyes.set(key, d); return d;
}
const creams = new Map<FeltTone | undefined, string>([[undefined, CREAM]]);
function creamIn(tone: FeltTone | undefined): string {
  let made = creams.get(tone);
  if (!made) {
    const packed = Uint32Array.of(0xacddf4);
    tonePixels(packed, tone!);
    creams.set(tone, made = `rgb(${new Uint8Array(packed.buffer).subarray(0, 3).join(" ")})`);
  }
  return made;
}
const moons = new Map<FeltTone | undefined, HTMLCanvasElement>();
function moonIn(tone: FeltTone | undefined): HTMLCanvasElement {
  const made = moons.get(tone);
  if (made) return made;
  const { image, packed } = workspace();
  packed.set(moon!);
  if (tone) tonePixels(packed, tone);
  const drawn = slab(EDGE);
  drawn.getContext("2d")!.putImageData(image, 0, 0);
  moons.set(tone, drawn); return drawn;
}
function blackAndWhiteDye(mini: boolean, key: number): Uint32Array {
  const cached = dyes.get(key); if (cached) return cached;
  const d = new Uint8ClampedArray(512 * 4);
  for (let i = 0; i < 256; i++) {
    d.fill((mini ? 102 : 88) * i / 109 + max(0, i - 127) * .58, i * 4, i * 4 + 3);
    d.fill(246 * i / 179, 1024 + i * 4, 1024 + i * 4 + 3);
  }
  const packed = new Uint32Array(d.buffer);
  dyes.set(key, packed); return packed;
}
function dye(col: number, mini: boolean, markStep: FeltLook["markStep"], key: number): Uint32Array {
  const cached = dyes.get(key); if (cached) return cached;
  const [R, G, B] = Array.from(tint(col, 3), (v, i) => mix(v, tint(col, 4)[i], col === GOLD ? .40 : .12));
  const shadow = markStep && tint(col, STEPS.indexOf(markStep));
  const [AR, AG, AB] = tint(ACCENTS[col], col === GOLD ? 3 : 4);
  const gain = (mini ? 1.33 : 1.13) * (col === GOLD ? 1.15 : 1);
  const d = new Uint8ClampedArray(512 * 4);
  for (let i = 0; i < 256; i++) {
    const j = i * 4, t = min(1.34, i * gain / 109), s = max(0, i - 127) * .58;
    const light = clamp(t, 0, 1);
    d[j] = (shadow ? mix(shadow[0], R, light) : R) * t + s;
    d[j + 1] = (shadow ? mix(shadow[1], G, light) : G) * t + s;
    d[j + 2] = (shadow ? mix(shadow[2], B, light) : B) * t + s;
    d[j + 1024] = AR * (i / 179); d[j + 1025] = AG * (i / 179); d[j + 1026] = AB * (i / 179);
  }
  const packed = new Uint32Array(d.buffer);
  dyes.set(key, packed); return packed;
}
function layer(kind: number, look: FeltLook, mini: boolean, full: boolean): HTMLCanvasElement {
  const { colour: col, markStep, blackAndWhite } = look, tone = blackAndWhite ? undefined : look.tone, colourDyes = AVATAR_COLOURS.length * 4 + 2;
  const plainKey = blackAndWhite ? colourDyes - 2 + (mini ? 1 : 0) : col * 4 + (markStep === "lit" ? 3 : markStep === "rest" ? 2 : mini ? 1 : 0);
  const dyeKey = plainKey + colourDyes * (tone === "softer" ? 2 : tone ? 1 : 0);
  const key = kind * colourDyes * 3 + dyeKey, cache = full ? large : layers, limit = full ? 3 : 40;
  const cached = cache.get(key);
  if (cached) { cache.delete(key); cache.set(key, cached); return cached; }
  const { image, packed } = workspace();
  const raw = tiles.get(kind)!, plain = blackAndWhite ? blackAndWhiteDye(mini, plainKey) : dye(col, mini, markStep, plainKey), table = tone ? toneTable(plain, tone, dyeKey) : plain, toned = tone && toner(tone);
  for (let i = 0; i < AREA; i++) {
    const own = raw[i];
    if (own < 0x1000000) { packed[i] = 0; continue; }
    const r = own & 255, g = own >> 8 & 255;
    if (!(own & 0xff0000) && ((!r && g > (kind === 18 ? 15 : 7)) || (!g && r > 40))) packed[i] = table[g || 256 + r] | own & 0xff000000;
    else packed[i] = toned ? toned(own) : own;
  }
  const n = full ? EDGE : mini ? 84 : 144;
  const upper = slab(n), ctx = upper.getContext("2d")!;
  if (full) ctx.putImageData(image, 0, 0);
  else {
    // Safari can copy a canvas late, after the next character is on it, so no two characters share one.
    const scratch = slab(EDGE);
    scratch.getContext("2d")!.putImageData(image, 0, 0);
    ctx.imageSmoothingQuality = "high"; ctx.drawImage(scratch, 0, 0, n, n);
  }
  if (cache.size >= limit) cache.delete(cache.keys().next().value!);
  cache.set(key, upper);
  return upper;
}

export function canvasPixels(px: number): number {
  return px > 80 ? EDGE : Math.ceil(px * min(3, max(2, globalThis.devicePixelRatio ?? 2)));
}
/** A character that tilts goes a little past its box. The canvas of a moving one is this much larger than the box. */
export const TILT_ROOM = 1.08;
export const movingCanvasPixels = (px: number) => Math.round(canvasPixels(px) * TILT_ROOM);

const RESTING_CACHE_LIMIT = 128;
const restingCache = new Map<string, HTMLCanvasElement>();
const RESTING_POSE = restingPose();

function isRestingPose(pose: AvatarPose): boolean {
  return pose.x === 0 && pose.y === 0 && pose.gx === 0 && pose.gy === 0 && pose.progress === 1 && pose.hit === 0 && pose.blink === 0 && pose.spin === 0;
}

function restingCacheKey(width: number, height: number, px: number, role: AvatarRole, look: FeltLook, room: number): string {
  const tone = typeof look.tone === "string" ? look.tone : look.tone ? JSON.stringify(look.tone) : "";
  return `${width}|${height}|${px}|${role}|${look.character}|${look.eyes}|${look.colour}|${look.blackAndWhite ? 1 : 0}|${look.markStep ?? ""}|${tone}|${room}`;
}

function renderFelt(ctx: Pen, size: number, px: number, role: AvatarRole, look: FeltLook, pose: AvatarPose, room: number): void {
  ctx.save(); ctx.translate(size / 2, size / 2);
  const scale = size / (100 * room) * (1 - .024 * pose.hit);
  ctx.scale(scale, scale);
  if (pose.progress < 1) { const t = 1 - pose.progress; ctx.translate(0, t * 2); ctx.rotate(-.05 * t); }
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  felt(ctx, px, role, look, pose, px <= 28);
  ctx.restore();
}

export function paintFelt(el: HTMLCanvasElement, px: number, role: AvatarRole, look: FeltLook, pose: AvatarPose = RESTING_POSE, room = 1): boolean {
  if (!feltReady(look.character)) return false;
  sampleTokens();
  const ctx = el.getContext("2d")!, width = el.width, height = el.height;
  ctx.clearRect(0, 0, width, height);
  // The cream eyes and the drawn details keep their colour in the canvas.
  el.style.filter = look.blackAndWhite ? "grayscale(1)" : "";
  if (width > 0 && height > 0 && isRestingPose(pose)) {
    const key = restingCacheKey(width, height, px, role, look, room);
    let cached = restingCache.get(key);
    if (cached) {
      restingCache.delete(key);
      restingCache.set(key, cached);
    } else {
      cached = document.createElement("canvas");
      cached.width = width;
      cached.height = height;
      renderFelt(cached.getContext("2d")!, width, px, role, look, pose, room);
      if (restingCache.size >= RESTING_CACHE_LIMIT) restingCache.delete(restingCache.keys().next().value!);
      restingCache.set(key, cached);
    }
    ctx.drawImage(cached, 0, 0);
    return true;
  }
  renderFelt(ctx, width, px, role, look, pose, room);
  return true;
}

const TURN_MS = 8;
/** Paint many tiles without a pause for the pointer: a new color takes longer than a frame for all
 *  of them, and a known one is done at once. Returns what stops the rest. */
export function paintInTurn(tiles: (() => void)[]): () => void {
  let next = 0, frame = 0;
  const paint = () => {
    const end = performance.now() + TURN_MS;
    while (next < tiles.length) { tiles[next++](); if (performance.now() > end) break; }
    if (next < tiles.length) frame = requestAnimationFrame(paint);
  };
  paint();
  return () => cancelAnimationFrame(frame);
}

const SOCKET = [
  [64, 225, 258], [64, 245, 256], [59, 258, 256], [72, 191, 257], [61, 220, 256], [66, 215, 256],
  [56, 224, 274], [56, 224, 254], [56, 224, 235], [57, 219, 276], [57, 219, 254], [57, 219, 240],
  [59, 164, 255], [51, 255, 242], [59, 227, 234], [42, 354, 256], [53, 245, 255], [42, 226, 250],
  [56, 235, 236], [40, 230, 257], [66, 254, 256], [55, 260, 264], [53, 362, 255], [67, 236, 257],
  [77.824, 188.5116279, 256], [58, 187.0232558, 257.4883721],
];
/** Heads have one size and one middle line. Hats, ears and rays do not count.
 *  The numbers are hundredths of the picture, and the places are from its centre. `face` is the middle of a face whose eyes stand beside it. */
const FIT: Record<AvatarCharacter, [scale: number, eyeLine: number, face?: number]> = {
  wizard: [1.037, -1],
  toadstool: [.916, 20],
  racer: [.846, 0],
  diver: [.962, -3],
  ghost: [.931, -2.5],
  officer: [1.091, -2],
  painter: [1.064, -2.5],
  headphones: [.974, -2.5],
  press: [1.091, -2.5],
  jester: [1.01, -2.5],
  director: [1.082, -1.5],
  terminal: [.843, -8.5],
  daisy: [.916, -2, -1.7],
  orbit: [.938, -1.5],
  flare: [.916, -1.5],
  kettle: [1.026, -4],
  centurion: [.98, -1],
  wings: [1.026, -4],
  owl: [.857, -4.5],
  sage: [.974, -7],
};
/** Shoulders end here, in the same unit, so that all characters stand on one ground. */
const GROUND = 44;
/** The cream of the character that is being drawn. */
let cream = CREAM;
type Pen = CanvasRenderingContext2D;
function polygon(p: Pen, points: number[]) { p.beginPath(); for (let j = 0; j < points.length; j += 2) p.lineTo(points[j], points[j + 1]); p.closePath(); }
function fill(p: Pen, c: string, shape?: Path2D) { p.fillStyle = c; if (shape) p.fill(shape); else p.fill(); }
function dot(p: Pen, x: number, y: number, w: number, h: number, c: string) { p.beginPath(); p.ellipse(x, y, w, h, 0, 0, TAU); fill(p, c); }
function line(p: Pen, c: string, w: number, shape: Path2D) { p.lineWidth = w; p.strokeStyle = c; p.stroke(shape); }
function rect(p: Pen, x: number, y: number, w: number, h: number, r: number, c: string) { p.beginPath(); p.roundRect(x, y, w, h, r); fill(p, c); }
const paths = new Map<string, Path2D>();
function path(p: Pen, d: string, c?: string): Path2D {
  let shape = paths.get(d);
  if (!shape) { shape = new Path2D(d); if (paths.size < 400) paths.set(d, shape); }
  if (c) fill(p, c, shape);
  return shape;
}
function spark(p: Pen, x: number, y: number, n: number, r: number, b: number, angle: number, c: string) {
  const ps: number[] = [];
  for (let i = 0; i < 2 * n; i++) { const t = angle + PI * i / n, m = i % 2 ? b : r; ps.push(x + m * cos(t), y + m * sin(t)); }
  polygon(p, ps); fill(p, c);
}

function felt(p: Pen, px: number, role: AvatarRole, look: FeltLook, a: AvatarPose, tiny: boolean) {
  const kind = KINDS[look.character], col = look.colour, upper = layer(kind, look, tiny, px > 80), tone = look.blackAndWhite ? undefined : look.tone, orbit = kind === ORBIT ? moonIn(tone) : null;
  cream = creamIn(tone);
  const { x, y, gx, hit, blink } = a;
  const [space, level, middle] = SOCKET[kind], object = kind >= 12 && kind !== 18 && kind !== 21 && kind !== 25, swatch = role === "eyes";
  const cx = (middle / 512 - .5) * 100;
  const cy = ((level + (kind >= 9 && kind <= 10 ? 19 : kind === 11 ? 19 : kind === 18 ? 0 : kind >= 15 ? 2 : 0)) / (kind === 11 ? 530 : kind >= 6 && kind < 9 ? 493 : 512) - .5) * 100;
  const studio = kind >= 6 && kind < 12 || kind === 18 || kind === 21;
  if (swatch) {
    p.beginPath(); p.roundRect(-45, -31, 90, 62, 11); p.clip();
    const mag = object ? 1.54 : 1.98;
    p.scale(mag, mag); p.translate(-cx, -cy);
  } else {
    if (kind === 23) p.translate(0, (hit * 2.1 - .85 * Math.sin(gx * 3.14)) * (tiny ? .25 : 1));
    p.translate(x * (tiny ? .35 : 1.35), y * (tiny ? .35 : 1.02) + hit * (tiny ? .25 : .74));
    p.rotate((x * (kind === 13 ? .21 : kind === 16 ? .235 : studio ? .074 : .093) + hit * (object ? -.084 : .035)) * (tiny ? .34 : 1));
    if (role === "sticker") {
      // Stickers are sold in this size, so they do not follow FIT.
      const scale = kind === 23 ? .87 : kind === 20 ? .972 : kind === ORBIT ? .83 : studio || kind >= 24 ? .902 : .916;
      p.translate(0, studio ? -1.12 : 0); p.scale(scale, scale);
    } else {
      const [scale, eyeLine, face = cx] = FIT[AVATAR_CHARACTERS[look.character]];
      p.beginPath(); p.rect(-100, -100, 200, 100 + GROUND); p.clip();
      p.translate(-face * scale, eyeLine - cy * scale); p.scale(scale, scale);
    }
  }
  const angle = gx * .59 + hit * .72, orbX = 40.5 * cos(angle) - 16 * sin(angle), orbY = -32 + 24 * sin(angle);
  const satellite = () => { p.save(); p.translate(orbX - 31.3, orbY + 32.5); p.drawImage(orbit!, -50, -50, 100, 100); p.restore(); };
  if (orbit && angle < -.22) satellite();
  p.drawImage(upper, -50, -50, 100, 100);
  if (orbit && angle >= -.22) satellite();
  const opened = max(.05, 1 - blink * .97);
  p.translate(cx + (object ? gx * 3 : 0), cy + (object ? a.gy * 3 : 0));
  if (kind === 12 && !tiny && !swatch) {
    p.save(); p.translate(-18, 12.4);
    rect(p, 0, 0, 4.4, 1.15, .28, cream);
    if (hit > .01) { p.globalAlpha = hit; for (let i = 0; i < 4; i++) rect(p, 6 + 3 * i, 0, 2, 1.15, .2, cream); }
    p.restore();
  }
  if (kind === 16 && !tiny && !swatch) {
    p.save(); p.translate(21, -31); p.rotate(gx * .43);
    spark(p, 0, 0, 4, 2 + 1.5 * hit + gx * 1.25, .84, 0, palette.ivory);
    p.restore();
  }
  drawEyes(p, role, kind, look.eyes, a, tiny, col, space / 5.12, opened);
}

const EYE_SIZES = [
  [8.36, 4.05], [6.91, 6.85], [8.95, 5.84], [7.82, 5.4], [3.47, 5.62],
  [7.62, 5.59], [8.57, 5.2], [7.67, 4.41], [6.88, 6.45], [7.24, 7.24], [7.48, 6.51], [7.57, 6.58],
];
let trance: Path2D[] | null = null;
function spiralTracks(): Path2D[] {
  trance ??= [1.05, 1.5, 2.28].map((turns) => {
    const curve = new Path2D();
    for (let n = 0; n <= 96; n++) {
      const k = n / 96, r = 8.36 * k, t = (k - 1) * turns * 2 * Math.PI + .2;
      if (n === 0) curve.moveTo(0, 0); else curve.lineTo(Math.cos(t) * r, Math.sin(t) * r);
    }
    return curve;
  });
  return trance;
}

function drawEyes(p: Pen, role: AvatarRole, kind: number, eyes: number, a: AvatarPose, tiny: boolean, col: number, spacing: number, opened: number) {
  const { gx, gy, hit } = a, object = kind >= 12 && kind !== 18 && kind !== 21 && kind !== 25;
  const [w, h] = EYE_SIZES[eyes];
  const ink = palette.ink;
  let scaleX = 1, scaleY = 1, gap = spacing, dx = 0, dy = 0;
  if (object) {
    const flower = kind === 13, flare = kind === 16, pc = kind === 12;
    const boost = kind === 19 ? 1.08 : kind === 20 ? 1.61 : kind === 22 ? 1.29 : kind === 23 ? 1.48 : kind === 24 ? 1.5 : flower ? 1.25 : flare ? 1.32 : 1.56;
    const squareCorner = eyes === 2;
    const edge = kind === 19 ? (squareCorner ? 16 : 17.65) : kind === 20 ? 29.7 : kind === 22 ? 21.18 : kind === 23 ? (squareCorner ? 23.03 : 24.41) : kind === 24 ? 30 : flower ? (squareCorner ? 19.9 : 21.78) : flare ? (squareCorner ? 22 : 23.8) : pc ? 24.25 : 31.6;
    scaleX = scaleY = boost;
    if (!pc) {
      if (eyes === 1) scaleX = scaleY = kind === 19 ? 1.154 : kind === 22 ? 1.39 : flower ? 1.45 : flare ? 1.55 : kind === 23 ? 1.62 : 1.74;
      if (eyes === 3) scaleY *= flower ? 1.14 : 1.065;
    }
    if (eyes === 1 || eyes === 9 || eyes === 8 || eyes === 10 || eyes === 11) scaleX = scaleY = min(scaleX, (edge - 1.6) / (w * 2));
    if (eyes === 4) scaleX *= 1.11;
    scaleX = min(scaleX, (edge - 1.1) / (2 * w));
    if (tiny) scaleY *= 1.075;
    const extent = w * scaleX;
    gap = clamp(spacing, extent + 1.04, edge - extent);
    dx = gx * (clamp(edge - gap - extent, 0, 3) - 3);
    if (pc) dy = -.64 - gy * 1.35;
    if (kind === 19 || kind === 20) dy = -gy * 2.68;
  } else {
    if (kind === 3) { scaleX = 1.09; scaleY = .95; gap = 14; }
    else if (kind === 5) { scaleX = 1.04; gap = 12.78; }
    else if (kind === 4 || kind === 0) { gap = 12.44; scaleX = 1.01; }
    else gap = kind === 2 ? 11.8 : 11.35;
    if (tiny) { scaleY *= 1.145; scaleX *= 1.044; }
    dy = -.54;
  }
  if (eyes === 9 || eyes === 6 || eyes === 1 || eyes >= 10 || eyes === 3) {
    if (!object && (eyes === 9 || eyes === 1)) scaleY *= .94;
    if (eyes === 9 && tiny) { scaleX *= 1.07; scaleY *= 1.06; }
  }
  for (const s of [-1, 1]) {
    p.save();
    if (kind === 25) { p.translate(s * .8, 0); p.scale(.86, .86); }
    const fringe = kind === 8 && s === 1;
    if (!object) {
      const outline = kind === 3 ? "M3.3 -6.68L25.26 -6.34V5.52L3.3 7.11Z" :
        fringe ? "M2.19 -7.52L10.19 -7.51L20.45 -1.11Q17.85 7.42 2.19 7.81Z" :
        kind === 5 ? "M2.4 -6.8Q12.45 -7.5 23.8 -6.31C23.27 4.12 14.76 7.75 2.4 8.04Z" :
        kind === 0 || kind === 4 ? "M2.6 -6.79Q13 -8.67 23.09 -6.32C22.19 3.95 14.71 7.74 2.6 8.21Z" :
        kind === 2 ? "M2.43 -7.32H22.34C21.25 5.05 14.66 8.03 2.43 8.08Z" :
        "M2.26 -7.58H22.32C20.89 4.83 14.55 7.88 2.26 8.01Z";
      const sy = tiny ? 1.086 : 1;
      p.scale(s, sy);
      const opening = path(p, outline);
      if (!tiny) { p.save(); p.globalAlpha = .72; line(p, palette.deep[col], .84, opening); p.restore(); }
      fill(p, ink, opening); p.clip(opening);
      p.scale(s, 1 / sy);
    }
    const focus = fringe;
    p.translate(s * (focus ? 10 : gap) + dx, dy + (focus ? .43 : 0));
    p.scale(scaleX * (focus ? .87 : 1), scaleY * (focus ? .93 : 1) * (eyes >= 10 ? 1 : opened));
    if (eyes === 0) {
      const lid = path(p, "M-8.36 -3.48L8.36 -3.48C7.62 7.16 -7.62 7.16 -8.36 -3.48Z", cream);
      p.clip(lid);
      dot(p, clamp(-3.2 + gx * 8.15, -6.27, 6.27), -1.4 + gy * 1.65, 3.14, 3.51, ink);
    } else if (eyes === 1) {
      dot(p, 0, 0, w, h, cream);
      p.clip();
      const r = tiny ? 2.79 : 2.28;
      dot(p, gx * 3.91, -.33 + gy * 2.7, r, r, ink);
    } else if (eyes === 3) {
      p.scale(s, 1);
      const lid = path(p, "M-7.03 -5.27Q-.56 -1.68 7.79 -.69C7.19 6.97 -7.87 8.32 -7.03 -5.27Z", cream);
      p.clip(lid);
      dot(p, -1.7 + s * gx * 3.45, .59 + gy * 1.6, 2.88, 3.04, ink);
    } else if (eyes === 2) {
      p.scale(-s, tiny ? 1.22 : 1);
      const lid = path(p, "M-8.95 -4.68L8.95 1.36Q-1.58 8.77 -8.95 -4.68Z", cream);
      p.clip(lid);
      const tx = -s * gx * 3.98 - .48;
      dot(p, tx, -1.47 + .31 * tx + gy * .61, 2.77, 2.93, ink);
    } else if (eyes === 4) {
      rect(p, -w + gx * 2.85, -h + gy * .68, w * 2, h * 2, w, cream);
    } else if (eyes === 5) {
      if (s < 0) {
        p.translate(0, -.8 + gy * .6); p.rotate(gx * .07);
        dot(p, 0, 0, 5.59, 5.59, cream); p.clip();
        dot(p, 1 + gx * 2.78, gy * 2 + .85, 2.52, 2.9, ink);
      } else {
        p.rotate(.125 + gy * .13);
        const lid = path(p, "M-7.5 -.33H7.62C6.33 6.36 -6.02 6.81 -7.5 -.33Z", cream);
        p.clip(lid); dot(p, gx * 4.82 - .7, .45 + gy, 2.81, 2.86, ink);
      }
    } else if (eyes === 6) {
      p.scale(s, 1);
      const lid = path(p, "M-8.57 .8Q-4.39 -6.73 8.57 -4.46C6.16 5.75 -1.23 7.1 -8.57 .8Z", cream);
      p.clip(lid);
      p.translate(s * gx * 3.46 - .31, .28 + gy * 1.04);
      p.scale((tiny ? 1.26 : 1) + hit * .72, 1);
      path(p, "M0 -7.2C-2.63 -2.95 -2.4 2.92 0 6.35C2.4 2.92 2.63 -2.95 0 -7.2Z", ink);
    } else if (eyes === 7) {
      p.translate(gx * .86, -gy * .8);
      p.rotate(-s * .12);
      path(p, "M-7.67 3.54C-6.41 -6.17 4.06 -8.93 7.67 3.54Q7.74 5.1 6.18 4.19Q.02 -2.52 -6.38 4.26Q-7.88 5.22 -7.67 3.54Z", cream);
    } else if (eyes === 8) {
      p.translate(gx * 1.35, gy * .68);
      p.rotate(gx * .34 + s * hit * .45);
      path(p, "M0 -6.45Q1.44 -1.3 6.88 0Q1.46 1.46 0 6.45Q-1.6 1.44 -6.88 0Q-1.46 -1.66 0 -6.45Z", cream);
    } else if (eyes === 9) {
      p.translate(gx * .37, gy * .24);
      dot(p, 0, 0, w, h, cream);
      p.clip();
      const reducedDetail = role === "choice" || role === "head";
      const tier = tiny ? 0 : reducedDetail ? 1 : 2;
      p.rotate(a.spin + gx * .9 + gy * .68);
      const pen = [3.04, 2.31, 1.67][tier];
      dot(p, 0, 0, pen * .82, pen * .82, ink);
      line(p, ink, pen, spiralTracks()[tier]);
    } else if (eyes === 10) {
      p.translate(.42 * gx, .3 * gy);
      p.rotate(s * .095);
      p.scale(1 - hit * .08, 1 + hit * .06);
      p.translate(gx * 1.1, gy * .93);
      p.rotate(-s * (.12 + hit * .215) + gx * .14);
      p.lineCap = "butt";
      line(p, palette.white, tiny ? 3.22 : 2.56, path(p, "M-3.72 -3.64L3.72 3.64M3.72 -3.64L-3.72 3.64"));
    } else if (eyes === 11) {
      p.translate(gx * .59, gy * .41 + .14);
      p.rotate(.12 * s + .04 * gx);
      const size = (tiny ? .9 : .85) * (1 + hit * .072);
      p.scale(size, size);
      path(p, "M0 -3.15C2.63 -7.88 8.44 -5.95 7.24 -1.32C6.45 1.65 2.45 4.65 0 6.37C-2.45 4.65 -6.45 1.65 -7.24 -1.32C-8.44 -5.95 -2.63 -7.88 0 -3.15Z", cream);
    }
    p.restore();
  }
}
