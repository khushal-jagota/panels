import type { Attachment } from "svelte/attachments";

/** How long a removed thing can come back with Undo. */
export const UNDO_WINDOW_MS = 8000;
const CHECK_MS = 250;

/** Calls `done` when the time is over. The time stops while the pointer or the focus is on it. */
export function undoWindow(done: () => void): Attachment<HTMLElement> {
  return (node) => {
    let left = UNDO_WINDOW_MS;
    const timer = setInterval(() => {
      if (node.matches(":hover, :focus-within")) return;
      left -= CHECK_MS;
      if (left > 0) return;
      clearInterval(timer);
      done();
    }, CHECK_MS);
    return () => clearInterval(timer);
  };
}
