/** The colours of a drawing in OKLab, read and written in place: lightness, then a and b. */
export type Lab = [lightness: number, a: number, b: number];
/** How far the characters are toned down: the most chroma, the lightness over which a loud colour also gets darker, and how much deeper the rest gets. */
const TONES = { soft: { most: .25, bright: .8, deeper: .05 }, softer: { most: .16, bright: .72, deeper: .15 } } as const;
export type FeltTone = keyof typeof TONES;

/** sRGB to linear light, for each byte. */
const LINEAR = Float64Array.from({ length: 256 }, (_, byte) => {
  const v = byte / 255;
  return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
});
const gamma = (v: number) => 255 * (v <= .0031308 ? 12.92 * v : 1.055 * Math.max(0, v) ** (1 / 2.4) - .055);
const clamp = (v: number) => Math.max(0, Math.min(1, v));

export function readLab(d: Uint8ClampedArray, i: number): Lab {
  const r = LINEAR[d[i]], g = LINEAR[d[i + 1]], b = LINEAR[d[i + 2]];
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
  const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
  const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  return [.2104542553 * l + .793617785 * m - .0040720468 * s, 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, .0259040371 * l + .7827717662 * m - .808675766 * s];
}
export function writeLab(d: Uint8ClampedArray, i: number, lightness: number, a: number, b: number): void {
  const l = (lightness + .3963377774 * a + .2158037573 * b) ** 3;
  const m = (lightness - .1055613458 * a - .0638541728 * b) ** 3;
  const s = (lightness - .0894841775 * a - 1.291485548 * b) ** 3;
  d[i] = gamma(4.0767416621 * l - 3.3077115913 * m + .2309699292 * s);
  d[i + 1] = gamma(-1.2684380046 * l + 2.6097574011 * m - .3413193965 * s);
  d[i + 2] = gamma(-.0041960863 * l - .7034186147 * m + 1.707614701 * s);
}
/** A loud colour comes down the most and a quiet one hardly moves, so the hues stay apart and nothing goes dusty. */
function toneLab([lightness, a, b]: Lab, tone: FeltTone): Lab {
  const { most, bright, deeper } = TONES[tone], chroma = Math.sqrt(a * a + b * b);
  if (chroma < .004) return [lightness, a, b];
  const keep = most * Math.tanh(chroma / most) / chroma;
  // What loses colour also goes a little deeper, so red turns to brick and not to pink.
  const drop = lightness * deeper * (1 - keep) * (1 - clamp((lightness - .8) / .1)) + clamp((lightness - bright) / .3) * chroma * (1 - keep) * .9;
  return [lightness - drop, a * keep, b * keep];
}
const byte = (v: number) => v < 0 ? 0 : v > 255 ? 255 : v;
/** How each block of 4 x 4 x 4 near colours moves. The middle of a block is worked out once, because the arithmetic for every pixel makes the sidebar slow. */
const moves = new Map<FeltTone, Int16Array>(), UNKNOWN = 1000, middle = new Uint8ClampedArray(3);
function learn(known: Int16Array, at: number, tone: FeltTone, r: number, g: number, b: number): void {
  middle[0] = r; middle[1] = g; middle[2] = b;
  const [lightness, x, y] = toneLab(readLab(middle, 0), tone);
  writeLab(middle, 0, lightness, x, y);
  known[at] = middle[0] - r; known[at + 1] = middle[1] - g; known[at + 2] = middle[2] - b;
}
/** Tones one pixel. A pixel is one number, with red in the low byte and alpha in the high one. */
export function toner(tone: FeltTone): (pixel: number) => number {
  const known = moves.get(tone) ?? new Int16Array(64 ** 3 * 3).fill(UNKNOWN);
  moves.set(tone, known);
  return (pixel) => {
    const r = pixel & 255, g = pixel >> 8 & 255, b = pixel >> 16 & 255;
    const at = ((r >> 2) << 12 | (g >> 2) << 6 | b >> 2) * 3;
    if (known[at] === UNKNOWN) learn(known, at, tone, r & 252 | 2, g & 252 | 2, b & 252 | 2);
    return byte(r + known[at]) | byte(g + known[at + 1]) << 8 | byte(b + known[at + 2]) << 16 | pixel & 0xff000000;
  };
}
export function tonePixels(pixels: Uint32Array, tone: FeltTone): void {
  const toned = toner(tone);
  for (let i = 0; i < pixels.length; i++) pixels[i] = toned(pixels[i]);
}
