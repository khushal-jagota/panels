import { pictureThePage } from "../pageSwipe/framePictures";
import { PICTURE_FRESH_MS } from "../pageSwipe/config";

export { replaceAddress } from "./phoneHistory";

const VISIT_PICTURE_WAIT_MS = 32;

let waiting: string | null = null;
/** A click changes the page at once. Only HTML on the page, in the Mac app, holds it for the frame or two that
 *  its picture takes, when the press left no time for it. */
export function visit(hash: string): void {
  const pictured = pictureThePage(PICTURE_FRESH_MS, VISIT_PICTURE_WAIT_MS);
  if (!pictured) { waiting = null; window.location.hash = hash; return; }
  waiting = hash;
  void pictured.then(() => {
    // A later click wins.
    if (waiting !== hash) return;
    waiting = null;
    window.location.hash = hash;
  });
}

export function backInWindow(): void {
  window.history.back();
}

export function replaceWindowURL(url: URL): void {
  history.replaceState(history.state, "", url);
}
