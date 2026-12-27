import type { AvatarCharacter } from "../../../../server/managers/logic/avatar";
import type { Theme } from "../appearance.svelte";
import { feltLook, loadFelt, paintFelt } from "../avatars/felt";
import { readLab, tonePixels, writeLab, type FeltTone } from "../avatars/oklab";
import { KEPT, TONES, type CREW_EYES } from "./config";
import { draw, hurry, type Drawing, type Turn, type Urgency } from "./drawingLine";

export type CrewLook = { character: AvatarCharacter; colour: string; eyes: (typeof CREW_EYES)[number]; tone?: FeltTone };
export type CrewInk = "rest" | "lit";

const smooth = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function canvas(pixels: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const element = document.createElement("canvas");
  element.width = element.height = pixels;
  // The pixels are read back, so the canvas stays in memory and never waits for the graphics card.
  const context = element.getContext("2d", { willReadFrequently: true })!;
  context.imageSmoothingQuality = "high";
  return [element, context];
}

/** The store lets go of what was used longest ago. A figure still holds the pictures that it shows. */
function recall<T>(kept: Map<string, T>, limit: number, key: string, make: () => T): T {
  const value = kept.has(key) ? kept.get(key)! : make();
  kept.delete(key);
  kept.set(key, value);
  if (kept.size > limit) kept.delete(kept.keys().next().value!);
  return value;
}
const cutouts = new Map<string, HTMLCanvasElement>(), pictures = new Map<string, { turn: Turn; url: Promise<string> }>();

function cutout({ character, colour, eyes }: CrewLook, pixels: number): HTMLCanvasElement {
  return recall(cutouts, KEPT.cutouts, `${character} ${colour} ${eyes} ${pixels}`, () => {
    const [element] = canvas(pixels);
    paintFelt(element, pixels / 3, "mini", { ...feltLook({ character, eyes }, colour), markStep: "lit" });
    return element;
  });
}

function* onDark(look: CrewLook, ink: CrewInk): Drawing {
  const source = cutout(look, 84), [element, context] = canvas(84);
  yield;
  context.drawImage(source, 0, 0);
  const image = context.getImageData(0, 0, 84, 84), d = image.data, [low, high] = TONES.dark[ink], color = ink === "lit" ? 1 : 0;
  if (look.tone) tonePixels(new Uint32Array(d.buffer), look.tone);
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const [lightness, a, b] = readLab(d, i);
    writeLab(d, i, low + Math.min(1, lightness) * (high - low), a * color, b * color);
  }
  context.putImageData(image, 0, 0);
  return element.toDataURL();
}

/** A bright edge goes down a step, or a collar or a wing melts into the light card. */
function* onPaper(look: CrewLook, ink: CrewInk, pixels: number): Drawing {
  const source = cutout(look, 336);
  yield;
  const wide = pixels * 2, [large, context] = canvas(wide);
  context.drawImage(source, 0, 0, wide, wide);
  const image = context.getImageData(0, 0, wide, wide), d = image.data, area = wide * wide;
  const tones = new Float32Array(area), as = new Float32Array(area), bs = new Float32Array(area);
  const [low, high] = TONES.light[ink], color = ink === "lit" ? 1 : 0;
  if (look.tone) tonePixels(new Uint32Array(d.buffer), look.tone);
  for (let i = 0; i < area; i += 1) {
    if (!d[i * 4 + 3]) continue;
    const [lightness, a, b] = readLab(d, i * 4);
    tones[i] = low + (high - low) * smooth(.08, .92, lightness);
    as[i] = a * color + .0042 * (1 - color);
    bs[i] = b * color + .014 * (1 - color);
  }
  yield;
  // Each pixel against the solid pixels in the 5 x 5 around it: first the sums along each row.
  const solid = new Uint8Array(area), sums = new Float64Array(area), solids = new Uint8Array(area);
  for (let i = 0; i < area; i += 1) solid[i] = d[i * 4 + 3] / 255 < .4 ? 0 : 1;
  for (let y = 0; y < wide; y += 1) for (let x = 0; x < wide; x += 1) {
    const i = y * wide + x, to = y * wide + Math.min(wide - 1, x + 2);
    for (let j = y * wide + Math.max(0, x - 2); j <= to; j += 1) if (solid[j]) { sums[i] += tones[j]; solids[i] += 1; }
  }
  for (let y = 0; y < wide; y += 1) for (let x = 0; x < wide; x += 1) {
    const i = y * wide + x, alpha = d[i * 4 + 3] = 255 * smooth(.2, .8, d[i * 4 + 3] / 255);
    if (!alpha) continue;
    const top = Math.max(0, y - 2), bottom = Math.min(wide - 1, y + 2);
    let sum = 0, near = 0;
    for (let row = top; row <= bottom; row += 1) { sum += sums[row * wide + x]; near += solids[row * wide + x]; }
    const open = (bottom - top + 1) * (Math.min(wide - 1, x + 2) - Math.max(0, x - 2) + 1) - near;
    let tone = tones[i] + (near ? tones[i] - sum / near : 0) * .6;
    if (open > 3) tone = Math.min(tone, .70);
    writeLab(d, i * 4, Math.max(.24, Math.min(.96, tone)), as[i], bs[i]);
  }
  yield;
  context.putImageData(image, 0, 0);
  const [element, small] = canvas(pixels);
  small.drawImage(large, 0, 0, pixels, pixels);
  return element.toDataURL();
}

/** `size` is in CSS pixels. */
export function crewPicture(wanted: CrewLook, ink: CrewInk, theme: Theme, size: number, density: number, urgency: Urgency): Promise<string> {
  // The gray picture is the same in every tone.
  const look = ink === "lit" ? wanted : { ...wanted, tone: undefined };
  // The dark picture has one size, and the browser scales it.
  const pixels = theme === "dark" ? 84 : Math.round(size * Math.min(3, Math.max(1, density)));
  const key = `${theme} ${look.character} ${look.colour} ${look.eyes} ${look.tone} ${ink} ${pixels}`;
  const { turn, url } = recall(pictures, KEPT.pictures, key, () => {
    const turn: Turn = { urgency };
    const url = loadFelt(look.character).then(() => draw(turn, theme === "dark" ? onDark(look, ink) : onPaper(look, ink, pixels)));
    url.catch(() => pictures.delete(key));
    return { turn, url };
  });
  hurry(turn, urgency);
  return url;
}
