import { DEPTH_SHIFT } from "../config";

/** Depth, the move between two pages: where each stands when the page in front covers this part
 *  (0 to 1) of the other. The page beneath moves at a slower pace, under a shade.
 *  The swipe moves pages with it, and Review its cards. */
export function depth(covered: number, width: number): { front: number; under: number; shade: number } {
  return { front: (1 - covered) * width, under: -DEPTH_SHIFT * covered * width, shade: covered };
}
