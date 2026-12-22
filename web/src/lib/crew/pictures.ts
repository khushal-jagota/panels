/** The crew's pictures: the Manager's own character as gray or colored ink. Every card shares them,
 *  and each one is drawn when a figure first needs it. */
import type { AvatarCharacter } from "../../../../server/managers/logic/avatar";
import type { Theme } from "../appearance.svelte";
import { feltLook, loadFelt, paintFelt } from "../avatars/felt";
import { TONES, type CREW_EYES } from "./config";

export type CrewLook = { character: AvatarCharacter; colour: string; eyes: (typeof CREW_EYES)[number] };
export type CrewInk = "rest" | "lit";

const linear = (v: number) => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
const gamma = (v: number) => 255 * (v <= .0031308 ? 12.92 * v : 1.055 * Math.max(0, v) ** (1 / 2.4) - .055);
const smooth = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
type Lab = [lightness: number, a: number, b: number];
function readLab(d: Uint8ClampedArray, i: number): Lab {
  const r = linear(d[i]), g = linear(d[i + 1]), b = linear(d[i + 2]);
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
  const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
  const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  return [.2104542553 * l + .793617785 * m - .0040720468 * s, 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, .0259040371 * l + .7827717662 * m - .808675766 * s];
}
function writeLab(d: Uint8ClampedArray, i: number, lightness: number, a: number, b: number): void {
  const l = (lightness + .3963377774 * a + .2158037573 * b) ** 3;
  const m = (lightness - .1055613458 * a - .0638541728 * b) ** 3;
  const s = (lightness - .0894841775 * a - 1.291485548 * b) ** 3;
  d[i] = gamma(4.0767416621 * l - 3.3077115913 * m + .2309699292 * s);
  d[i + 1] = gamma(-1.2684380046 * l + 2.6097574011 * m - .3413193965 * s);
  d[i + 2] = gamma(-.0041960863 * l - .7034186147 * m + 1.707614701 * s);
}
function canvas(pixels: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const element = document.createElement("canvas");
  element.width = element.height = pixels;
  const context = element.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  return [element, context];
}

function once<T>(kept: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  let made = kept.get(key);
  if (!made) {
    made = make();
    // Artwork that did not load is asked for again the next time.
    made.catch(() => kept.delete(key));
    kept.set(key, made);
  }
  return made;
}
const cutouts = new Map<string, Promise<HTMLCanvasElement>>(), pictures = new Map<string, Promise<string>>();

/** The character as the portrait paints it, at a width of `pixels`. */
function cutout({ character, colour, eyes }: CrewLook, pixels: number): Promise<HTMLCanvasElement> {
  return once(cutouts, `${character} ${colour} ${eyes} ${pixels}`, () => loadFelt(character).then(() => {
    const [element] = canvas(pixels);
    paintFelt(element, pixels / 3, "mini", { ...feltLook({ character, eyes }, colour), markStep: "lit" });
    return element;
  }));
}

/** Ink on the dark card. The dark face takes the card's own lightness, so the eyes stand out most. */
async function onDark(look: CrewLook, ink: CrewInk): Promise<string> {
  const source = await cutout(look, 84), [element, context] = canvas(84);
  context.drawImage(source, 0, 0);
  const image = context.getImageData(0, 0, 84, 84), d = image.data, [low, high] = TONES.dark[ink], color = ink === "lit" ? 1 : 0;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const [lightness, a, b] = readLab(d, i);
    writeLab(d, i, low + Math.min(1, lightness) * (high - low), a * color, b * color);
  }
  context.putImageData(image, 0, 0);
  return element.toDataURL();
}

/** Ink on paper keeps the felt's own shading: dark edges, a dark face and light eyes. Its black comes
 *  up to a soft gray. A bright edge goes down a step, so that a collar or a wing does not melt into
 *  the card. It is drawn at its exact size on the screen and sharpened a little. */
async function onPaper(look: CrewLook, ink: CrewInk, pixels: number): Promise<string> {
  const source = await cutout(look, 336), wide = pixels * 2, [large, context] = canvas(wide);
  context.drawImage(source, 0, 0, wide, wide);
  const image = context.getImageData(0, 0, wide, wide), d = image.data, area = wide * wide;
  const tones = new Float32Array(area), as = new Float32Array(area), bs = new Float32Array(area);
  const [low, high] = TONES.light[ink], color = ink === "lit" ? 1 : 0;
  for (let i = 0; i < area; i += 1) {
    const [lightness, a, b] = readLab(d, i * 4);
    tones[i] = low + (high - low) * smooth(.08, .92, lightness);
    as[i] = a * color + .0042 * (1 - color);
    bs[i] = b * color + .014 * (1 - color);
  }
  for (let y = 0; y < wide; y += 1) for (let x = 0; x < wide; x += 1) {
    const i = y * wide + x;
    let sum = 0, near = 0, open = 0;
    for (let v = -2; v <= 2; v += 1) for (let u = -2; u <= 2; u += 1) {
      const nx = x + u, ny = y + v;
      if (nx < 0 || ny < 0 || nx >= wide || ny >= wide) continue;
      if (d[(ny * wide + nx) * 4 + 3] / 255 < .4) { open += 1; continue; }
      sum += tones[ny * wide + nx]; near += 1;
    }
    let tone = tones[i] + (near ? tones[i] - sum / near : 0) * .6;
    if (open > 3) tone = Math.min(tone, .70);
    writeLab(d, i * 4, Math.max(.24, Math.min(.96, tone)), as[i], bs[i]);
  }
  for (let i = 3; i < d.length; i += 4) d[i] = 255 * smooth(.2, .8, d[i] / 255);
  context.putImageData(image, 0, 0);
  const [element, small] = canvas(pixels);
  small.drawImage(large, 0, 0, pixels, pixels);
  return element.toDataURL();
}

/** One figure's picture, as a URL. `size` is in CSS pixels and `density` is the screen's. */
export function crewPicture(look: CrewLook, ink: CrewInk, theme: Theme, size: number, density: number): Promise<string> {
  const name = `${look.character} ${look.colour} ${look.eyes} ${ink}`;
  if (theme === "dark") return once(pictures, `dark ${name}`, () => onDark(look, ink));
  const pixels = Math.round(size * Math.min(3, Math.max(1, density)));
  return once(pictures, `light ${name} ${pixels}`, () => onPaper(look, ink, pixels));
}
