import { untrack } from "svelte";

/** What the button of the top line says, and how many pages draw one now. The frame draws its own
 *  on a page without a top line, so there is always a way out. */
export const phoneTopButton = $state({ reviewWaits: false, unreachable: false, shown: 0 });

export function showTopButton(): () => void {
  untrack(() => { phoneTopButton.shown += 1; });
  return () => { untrack(() => { phoneTopButton.shown -= 1; }); };
}
