/** Pending automatic starts are limited. Running turns are not. */
export const MAX_AUTOMATIC_STARTS = 4;
export const AUTOMATIC_START_INTERVAL_SECONDS = 1;
/** A waiting start asks again each interval. After three without a question it holds up nobody. */
export const STILL_ASKS_SECONDS = 3 * AUTOMATIC_START_INTERVAL_SECONDS;
/** Twice the slowest start on record, ten minutes on 22 December 2026 with VPS 1 overloaded. */
export const LONG_PLACE_HOLD_SECONDS = 20 * 60;
