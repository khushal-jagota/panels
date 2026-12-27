/** The tunable numbers of the two-finger page swipe in the Mac app. Its timings are the shared
 *  ones in lib/motion, and its colours are tokens (--page-swipe-*). */

/** A sideways scroll becomes a swipe after this much travel, and only while its vertical part
 *  stays under half of its sideways part. Safari uses the same two numbers. */
export const START_PX = 15;
export const MAX_SLOPE = 0.5;

/** The page changes when the fingers lift past half of the way, or in a flick (px per ms). */
export const HALF = 0.5;
export const FLICK_PX_PER_MS = 0.6;
/** The speed at the lift is read over this last part of the swipe. A longer one would miss a
 *  reader who turns back just before the lift. */
export const SPEED_WINDOW_MS = 60;
/** A scroll with a pause this long is over, when nothing said that the fingers lifted. */
export const QUIET_MS = 500;

/** Depth: the page beneath moves by this part of the pane's width. */
export const DEPTH_SHIFT = 0.3;
/** Short slide: the travel that completes it, and how far the page moves. */
export const SHORT_REACH_PX = 400;
export const SHORT_SHIFT_PX = 56;
/** With no page to go to, the page gives at most this much, and ever more slowly. */
export const GIVE_PX = 36;
export const GIVE_SOFTNESS_PX = 160;

/** How many pages keep their place and a copy. */
export const PAGES_KEPT = 10;
/** A copy stands in for its page for at most this long. It is the wait before a page shows its
 *  own placeholder (--skeleton-delay). */
export const ARRIVAL_WAIT_MS = 1000;
/** A page that draws later than this no longer goes to the place where the reader left it. */
export const PLACE_WAIT_MS = 15_000;
/** A page that still enters stands this near to its copy, so a press on the copy is a press on it. */
export const PRESS_SLACK_PX = 4;
