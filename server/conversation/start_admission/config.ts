export const MAX_AUTOMATIC_STARTS = 4;
export const AUTOMATIC_START_INTERVAL_SECONDS = 1;
/** Waiting starts ask at different paces. One that asked this lately still waits, whoever asks. */
export const STILL_ASKS_SECONDS = 3 * AUTOMATIC_START_INTERVAL_SECONDS;
/** A longer gap is no pace but an absence. So a start that does not ask holds up others for ten
 * seconds at most. */
export const SLOWEST_PACE_SECONDS = 5;
/** Twice the slowest start on record, ten minutes on 22 December 2026 with VPS 1 overloaded. */
export const LONG_PLACE_HOLD_SECONDS = 20 * 60;
