import type { AVATAR_EYES } from "../../../../server/managers/logic/avatar";

export const MOST_FIGURES = 20;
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

/** Milliseconds: at most this far apart, and this long in all. */
export const STAGGER = { apart: 140, inAll: 1200 };
export const BEAT_MS = 6000;
export const FIRST_BEAT_MS = 1200;
export const NOD_MS = 1200;
export const DOT_WAVE = { duration: 620, apart: 130 };
export const HELLO = { apart: 70, inAll: 700 };

export const SLICE_MS = 6;
export const PAUSE_MS = 16;
export const IDLE_DEADLINE_MS = 300;
export const KEPT = { cutouts: CREW_EYES.length, pictures: 400 };
