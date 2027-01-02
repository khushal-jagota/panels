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
/** With no page to go to, the page gives at most this much, and ever more slowly. */
export const GIVE_PX = 36;
export const GIVE_SOFTNESS_PX = 160;

/** How many pages keep their place and a copy. Each step counts, also to a page seen before. */
export const PAGES_KEPT = 20;
/** A page waits for the picture of its HTML for at most this long. It takes 10 to 20 ms. */
export const PICTURE_WAIT_MS = 120;
/** A picture from the press still shows the page at the click. */
export const PICTURE_FRESH_MS = 400;
/** A copy stands in for its page for at most this long. It is the wait before a page shows its
 *  own placeholder (--skeleton-delay). */
export const ARRIVAL_WAIT_MS = 1000;
/** A page that draws later than this no longer goes to the place where the reader left it. */
export const PLACE_WAIT_MS = 15_000;
/** A page that still enters stands this near to its copy, so a press on the copy is a press on it. */
export const PRESS_SLACK_PX = 4;
