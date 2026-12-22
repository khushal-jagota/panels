/** The crew on the large Manager cards: every value that sets its look and pace. */
import type { AVATAR_EYES } from "../../../../server/managers/logic/avatar";

/** The most figures one card shows. The words still give the full number. */
export const MOST_FIGURES = 20;
/** The eyes of the figures, in turn. */
export const CREW_EYES = ["deadpan", "round", "skeptic", "joy", "pips", "spark"] as const satisfies readonly (typeof AVATAR_EYES)[number][];

/** The rows by the free height under the name: each row's figure size and its height above the ground. */
export const ROWS = [
  { free: 32, rows: [{ size: 24, up: 0 }, { size: 19, up: 8 }, { size: 15, up: 14 }] },
  { free: 22, rows: [{ size: 18, up: 0 }, { size: 14, up: 7 }] },
  { free: -Infinity, rows: [{ size: 14, up: 0 }] },
] as const;

/** Lightness in OKLab. The artwork's black goes to the first value and its white to the second. */
export const TONES = {
  dark: { rest: [.20, .84], lit: [.16, .95] },
  light: { rest: [.47, .90], lit: [.34, .93] },
} as const;

/** Changes that come together follow one another: at most this far apart, and this long in all. */
export const STAGGER = { apart: 140, inAll: 1200 };
/** At rest, one figure in the whole sidebar nods once in this time. */
export const BEAT_MS = 6000;
export const FIRST_BEAT_MS = 1200;
export const NOD_MS = 1200;
export const DOT_WAVE = { duration: 620, apart: 130 };
/** The wave through a crew when the pointer arrives. */
export const HELLO = { apart: 70, inAll: 700 };

/** The page waits at most about this long for a drawing before it can answer again. */
export const SLICE_MS = 6;
/** What stays in memory: the large cutouts of one card's eyes, and the small pictures of a full sidebar. */
export const KEPT = { cutouts: CREW_EYES.length, pictures: 400 };
