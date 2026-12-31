export { replaceAddress } from "./phoneHistory";

// A transition captures a picture before applying its change. A second press
// must commit that change first, even if the browser skips the picture.
let pendingFileChange: (() => void) | undefined;

export function finishFileChange(): void {
  pendingFileChange?.();
}

export function fileChange(update: () => void): () => void {
  const apply = () => {
    if (pendingFileChange !== apply) return;
    pendingFileChange = undefined;
    update();
  };
  pendingFileChange = apply;
  return apply;
}

export function visit(hash: string): void {
  finishFileChange();
  window.location.hash = hash;
}

export function backInWindow(): void {
  finishFileChange();
  window.history.back();
}

export function replaceWindowURL(url: URL): void {
  history.replaceState(history.state, "", url);
}
